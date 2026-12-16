terraform {
  required_version = ">= 1.6"

  required_providers {
    runpod = {
      source  = "runpod/runpod"
      version = "~> 2.2"
    }
  }
}

provider "runpod" {}

variable "data_center" {
  type = string
}

variable "volume_gb" {
  type    = number
  default = 600
}

resource "runpod_network_volume" "model" {
  name        = "harness-deepseek-4-1"
  data_center = var.data_center
  size        = var.volume_gb

  lifecycle {
    prevent_destroy = true
  }
}

output "volume_id" {
  value = runpod_network_volume.model.id
}
