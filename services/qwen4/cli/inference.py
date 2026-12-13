import gc
import importlib
import json
import os
import signal
import sys
import time
from pathlib import Path

from fsqueue import atomic_json, read_json

MODEL = "Qwen/Qwen4-35B-A3B"
MODEL_REVISION = os.environ.get("MODEL_REVISION", "c93e56b88723044caa5fb44d752795e41f7a0cc8")
LLM_QUANT = os.environ.get("LLM_QUANT", "none")
LLM_DTYPE = os.environ.get("LLM_DTYPE", "bfloat16")
LLM_DEVICE_MAP = os.environ.get("LLM_DEVICE_MAP", "auto")
LLM_MAX_MEMORY = os.environ.get("LLM_MAX_MEMORY", "{}")
LLM_OFFLOAD_DIR = os.environ.get("LLM_OFFLOAD_DIR", "")
CONTEXT_TOKENS = os.environ.get("CONTEXT_TOKENS", "32768")
MAX_OUTPUT_TOKENS = os.environ.get("MAX_OUTPUT_TOKENS", "16384")


def generate(request):
    # Imports and cached-model loads happen only in the consumer's GPU subprocess.
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    import torch
    from transformers import AutoTokenizer, BitsAndBytesConfig, Qwen4MoeForCausalLM

    if request["model"] != MODEL:
        raise ValueError("Unsupported model")
    if not torch.cuda.is_available():
        raise RuntimeError("CUDA is required for this consumer")
    if LLM_DTYPE not in ("bfloat16", "float16", "float32"):
        raise ValueError("LLM_DTYPE must be bfloat16, float16 or float32")
    dtype = getattr(torch, LLM_DTYPE)
    memory = json.loads(LLM_MAX_MEMORY)
    if not isinstance(memory, dict):
        raise ValueError("LLM_MAX_MEMORY must be a JSON object mapping GPU numbers and cpu to memory limits")
    maximum_memory = {int(key) if key.isdigit() else key: value for key, value in memory.items()}
    options = {
        "revision": MODEL_REVISION,
        "local_files_only": True,
        "device_map": LLM_DEVICE_MAP,
        "dtype": dtype,
    }
    if maximum_memory:
        options["max_memory"] = maximum_memory
    if LLM_OFFLOAD_DIR:
        options["offload_folder"] = LLM_OFFLOAD_DIR
    if LLM_QUANT == "4bit":
        options["quantization_config"] = BitsAndBytesConfig(
            load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=dtype,
            bnb_4bit_use_double_quant=True,
        )
    elif LLM_QUANT == "8bit":
        options["quantization_config"] = BitsAndBytesConfig(load_in_8bit=True)
    elif LLM_QUANT != "none":
        raise ValueError("LLM_QUANT must be none, 4bit or 8bit")

    tokenizer = AutoTokenizer.from_pretrained(
        MODEL, revision=MODEL_REVISION, trust_remote_code=True, local_files_only=True,
    )
    # Import the parser shipped with this exact tokenizer revision.
    package = tokenizer.__class__.__module__.rsplit(".", 1)[0]
    parse_response = importlib.import_module(package + ".encoding_qwen4").parse_assistant_response_ids
    inputs = tokenizer.apply_chat_template(
        request["messages"], tools=[], add_generation_prompt=True, tokenize=True,
        return_tensors="pt", return_dict=True, reasoning_effort="off", preserve_thinking=True,
    )
    prompt_length = inputs["input_ids"].shape[1]
    output_budget = request["max_output_tokens"]
    if type(output_budget) is not int or not 1 <= output_budget <= int(MAX_OUTPUT_TOKENS):
        raise ValueError("Output budget exceeds the configured limit")
    if int(CONTEXT_TOKENS) < 1 or prompt_length + output_budget > int(CONTEXT_TOKENS):
        raise ValueError("Input and output budget exceed CONTEXT_TOKENS")
    # The text-only class handles the checkpoint's nested text config and skips vision.
    model = Qwen4MoeForCausalLM.from_pretrained(MODEL, **options)
    model.eval()
    context_limit = getattr(model.config, "max_position_embeddings", int(CONTEXT_TOKENS))
    if prompt_length + output_budget > context_limit:
        raise ValueError("Input and output budget exceed the model context limit")
    remaining = request["deadline"] - time.time()
    if remaining <= 0:
        raise TimeoutError("Response deadline exceeded")
    inputs = inputs.to(model.device)
    eos = tokenizer.eos_token_id
    if eos is None:
        raise RuntimeError("Tokenizer has no end-of-message token")
    sampling = request["temperature"] > 0
    with torch.inference_mode():
        output = model.generate(
            **inputs, max_new_tokens=output_budget, max_time=remaining,
            do_sample=sampling,
            temperature=request["temperature"] if sampling else None,
            top_p=request["top_p"] if sampling else None,
            top_k=None, min_p=None, typical_p=None,
            repetition_penalty=1.0, num_beams=1,
            eos_token_id=eos, pad_token_id=tokenizer.pad_token_id or eos,
        )
    if time.time() >= request["deadline"]:
        raise TimeoutError("Response deadline exceeded")
    generated = output[0][prompt_length:].tolist()
    exhausted = len(generated) >= output_budget and (not generated or generated[-1] != eos)
    # The tokenizer prefilled an empty thinking block. The parser requires it.
    prefill = tokenizer.tokenize_segment("<think></think>", allow_special=True)
    body = generated
    tool_open = tokenizer.tokenize_segment("<tool_call>", allow_special=True)[0]
    if exhausted and tool_open in body:
        # A truncated unsupported tool block is not safe to expose as plain text.
        body = body[:body.index(tool_open)]
    parsed = parse_response(prefill + body, tokenizer)
    if parsed.get("tool_calls"):
        raise RuntimeError("Model emitted an unsupported tool call")
    text = parsed.get("content") or ""
    result = {
        "text": text,
        "exhausted": exhausted,
        "usage": {
            "input_tokens": prompt_length,
            "output_tokens": len(generated),
            "total_tokens": prompt_length + len(generated),
            "input_tokens_details": {"cached_tokens": 0},
            "output_tokens_details": {"reasoning_tokens": 0},
        },
    }
    del output, inputs, model, tokenizer
    gc.collect()
    torch.cuda.empty_cache()
    return result


def main():
    directory = Path(sys.argv[1])
    request = read_json(directory / "request.json")
    remaining = request["deadline"] - time.time()
    if remaining <= 0:
        atomic_json(directory / "result.json", {"error": {"code": "server_error", "message": "Response deadline exceeded"}})
        return
    # A kernel deadline also applies if the parent dies or a native load hangs.
    signal.signal(signal.SIGALRM, signal.SIG_DFL)
    signal.setitimer(signal.ITIMER_REAL, remaining)
    try:
        result = generate(request)
    except Exception as error:
        print("qwen4 inference: " + str(error), file=sys.stderr, flush=True)
        result = {"error": {
            "code": "invalid_prompt" if isinstance(error, ValueError) else "server_error",
            "message": str(error)[:2048],
        }}
    atomic_json(directory / "result.json", result)


if __name__ == "__main__":
    main()
