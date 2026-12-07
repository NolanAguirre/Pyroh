if (( ${+PYROH_ORIGINAL_ZDOTDIR} )); then
    ZDOTDIR=$PYROH_ORIGINAL_ZDOTDIR
else
    unset ZDOTDIR
fi
unset PYROH_ORIGINAL_ZDOTDIR

if [[ -o interactive && ! -o login ]]; then
    function _pyroh_preexec {
        _pyroh_command_running=1
        builtin printf '\033]133;C\a' >| /dev/tty
    }

    function _pyroh_precmd {
        local command_status=$?
        if (( _pyroh_command_running )); then
            _pyroh_command_running=0
            builtin printf '\033]133;D;%s\a' "$command_status" >| /dev/tty
        else
            builtin printf '\033]133;A\a' >| /dev/tty
        fi
    }

    function _pyroh_install_hooks {
        builtin emulate -L zsh
        typeset -gi _pyroh_command_running=0
        preexec_functions+=(_pyroh_preexec)
        precmd_functions=(_pyroh_precmd "${precmd_functions[@]}")
        unfunction _pyroh_install_hooks
        if (( $# )); then
            # The first precmd has already run when sched calls us.
            _pyroh_precmd
            return "$1"
        fi
    }

    # Let .zshrc finish setting up its own hooks before adding ours.
    if ! builtin sched +0 '_pyroh_install_hooks "$?" && :' 2>/dev/null; then
        _pyroh_install_hooks
    fi
fi

# Source at top level so zsh uses the user's options and ZDOTDIR for later files.
if [[ ( -r "${ZDOTDIR-$HOME}/.zshenv" || -r "${ZDOTDIR-$HOME}/.zshenv.zwc" ) &&
      ! "${ZDOTDIR-$HOME}/.zshenv" -ef "${(%):-%x}" ]]; then
    builtin source -- "${ZDOTDIR-$HOME}/.zshenv"
fi
