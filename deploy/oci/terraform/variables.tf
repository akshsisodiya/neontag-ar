# Input variables. Resource Manager fills tenancy_ocid, compartment_ocid and region itself (see schema.yaml);
# in Cloud Shell pass them as TF_VAR_* environment variables or in a terraform.tfvars file (git-ignored, see
# terraform.tfvars.example). Nothing here is secret: the SSH key is a PUBLIC key.

variable "tenancy_ocid" {
  description = "OCID of the tenancy (Profile menu > Tenancy). Used to look up availability domains and images."
  type        = string

  validation {
    condition     = can(regex("^ocid1\\.tenancy\\.", var.tenancy_ocid))
    error_message = "tenancy_ocid must be a tenancy OCID (ocid1.tenancy....)."
  }
}

variable "compartment_ocid" {
  description = "OCID of the compartment that will hold every resource (the root compartment = the tenancy OCID is fine)."
  type        = string

  validation {
    condition     = can(regex("^ocid1\\.(compartment|tenancy)\\.", var.compartment_ocid))
    error_message = "compartment_ocid must be a compartment or tenancy OCID."
  }
}

variable "config_file_profile" {
  description = "Cloud Shell only, normally empty: the profile of the OCI config file (OCI_CONFIG_FILE) the provider signs in with, if plain sign-in fails (runbook step 4). Resource Manager ignores it."
  type        = string
  default     = ""
}

variable "region" {
  description = "OCI region identifier. Always Free resources exist only in the tenancy's HOME region."
  type        = string
  default     = "ap-mumbai-1"
}

variable "availability_domain_number" {
  description = "Which availability domain to use (1 = first). Mumbai has one; in regions with three, try another on 'Out of capacity'."
  type        = number
  default     = 1

  validation {
    condition     = var.availability_domain_number >= 1 && var.availability_domain_number <= 3
    error_message = "availability_domain_number must be 1, 2 or 3."
  }
}

variable "ssh_public_key" {
  description = "SSH PUBLIC key (one line, e.g. 'ssh-ed25519 AAAA... name') for the 'ubuntu' user."
  type        = string

  validation {
    condition     = can(regex("^(ssh-(ed25519|rsa)|ecdsa-sha2-nistp(256|384|521)) [A-Za-z0-9+/=]+", trimspace(var.ssh_public_key)))
    error_message = "ssh_public_key must be an OpenSSH public key line (ssh-ed25519 / ssh-rsa / ecdsa-sha2-...)."
  }
}

variable "admin_cidr" {
  description = "Address range allowed to reach SSH (TCP 22), e.g. your public IP as 203.0.113.7/32. 0.0.0.0/0 opens SSH to the internet (key-only login, but noisy)."
  type        = string

  validation {
    condition     = can(cidrhost(var.admin_cidr, 0)) && can(regex("^[0-9.]+/[0-9]+$", var.admin_cidr))
    error_message = "admin_cidr must be an IPv4 CIDR block such as 203.0.113.7/32."
  }
}

variable "instance_shape" {
  description = "Compute shape. VM.Standard.A1.Flex (Arm) is Always Free up to the tenancy's A1 allowance; VM.Standard.E2.1.Micro (1 GB RAM) is the fallback (see the runbook: it cannot build the image itself)."
  type        = string
  default     = "VM.Standard.A1.Flex"
}

variable "instance_ocpus" {
  description = "OCPUs for a Flex shape (ignored for fixed shapes). Only the tenancy's Always Free A1 allowance is free (reported as 2 OCPU / 12 GB per tenancy in 2026; check the console's limits): more is billed on a Pay-As-You-Go account."
  type        = number
  default     = 1

  validation {
    condition     = var.instance_ocpus >= 1 && var.instance_ocpus <= 4
    error_message = "instance_ocpus must be between 1 and 4 (values above the Always Free allowance are billed)."
  }
}

variable "instance_memory_gb" {
  description = "Memory in GB for a Flex shape (ignored for fixed shapes). Only the tenancy's Always Free A1 allowance is free (reported as 2 OCPU / 12 GB per tenancy in 2026): more is billed on a Pay-As-You-Go account."
  type        = number
  default     = 6

  validation {
    condition     = var.instance_memory_gb >= 2 && var.instance_memory_gb <= 24
    error_message = "instance_memory_gb must be between 2 and 24 (values above the Always Free allowance are billed)."
  }
}

variable "boot_volume_size_gb" {
  description = "Boot volume size in GB (Always Free: 200 GB of block storage in total; 50 GB is the minimum)."
  type        = number
  default     = 50

  validation {
    condition     = var.boot_volume_size_gb >= 50 && var.boot_volume_size_gb <= 200
    error_message = "boot_volume_size_gb must be between 50 and 200."
  }
}

variable "image_ocid" {
  description = "Optional: a specific image OCID. Empty = the newest Canonical Ubuntu 24.04 image for the shape (aarch64 on A1)."
  type        = string
  default     = ""
}

variable "swap_size_gb" {
  description = "Swap file size in GB created at first boot (a small safety net for the image build)."
  type        = number
  default     = 2

  validation {
    condition     = var.swap_size_gb >= 0 && var.swap_size_gb <= 16
    error_message = "swap_size_gb must be between 0 and 16."
  }
}

variable "repo_url" {
  description = "Public git repository the VM clones and builds."
  type        = string
  default     = "https://github.com/akshsisodiya/neontag-ar.git"

  validation {
    condition     = can(regex("^https://[A-Za-z0-9._~/-]+$", var.repo_url))
    error_message = "repo_url must be a plain https:// git URL."
  }
}

variable "git_ref" {
  description = "Branch, tag or commit the first deployment builds (later updates: deploy.sh on the VM)."
  type        = string
  default     = "main"

  validation {
    condition     = can(regex("^[A-Za-z0-9][A-Za-z0-9._/-]*$", var.git_ref))
    error_message = "git_ref may contain letters, digits, '.', '_', '/' and '-' only."
  }
}

variable "acme_email" {
  description = "Optional e-mail for the certificate authority (expiry notices). When set, Caddy can also fall back to ZeroSSL if Let's Encrypt refuses. Leave empty for none."
  type        = string
  default     = ""

  validation {
    condition     = var.acme_email == "" || can(regex("^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}$", var.acme_email))
    error_message = "acme_email must be empty or a plain e-mail address."
  }
}

variable "site_address" {
  description = "Optional hostname to serve instead of the default <a-b-c-d>.sslip.io derived from the reserved IP (e.g. a custom domain whose DNS A record points at the reserved IP)."
  type        = string
  default     = ""

  validation {
    condition     = var.site_address == "" || can(regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$", var.site_address))
    error_message = "site_address must be empty or a lower-case hostname."
  }
}

variable "name_prefix" {
  description = "Prefix for resource display names."
  type        = string
  default     = "neontag"

  validation {
    condition     = can(regex("^[a-z][a-z0-9]{0,14}$", var.name_prefix))
    error_message = "name_prefix must be 1-15 lower-case letters/digits, starting with a letter (it is also the DNS label)."
  }
}

variable "vcn_cidr" {
  description = "Address range of the virtual cloud network."
  type        = string
  default     = "10.42.0.0/16"
}

variable "subnet_cidr" {
  description = "Address range of the public subnet (inside vcn_cidr)."
  type        = string
  default     = "10.42.1.0/24"
}

variable "enable_http3" {
  description = "Also allow UDP 443 (HTTP/3 / QUIC). Caddy serves HTTP/3 automatically; TCP 443 always works."
  type        = bool
  default     = true
}
