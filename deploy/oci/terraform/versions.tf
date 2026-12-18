# NeonTag AR on Oracle Cloud (OCI) Always Free: provider and Terraform versions.
#
# Works from OCI Cloud Shell (terraform init && terraform apply) and as a Resource Manager stack (upload the
# repository zip, working directory deploy/oci/terraform). Neither needs credentials in this repository:
# Cloud Shell and Resource Manager authenticate as the signed-in user. See docs/deployment.md (runbook).

terraform {
  required_version = ">= 1.5.0"

  required_providers {
    oci = {
      source  = "oracle/oci"
      version = ">= 6.0.0"
    }
  }
}

provider "oci" {
  region = var.region
  # Normally unset: Cloud Shell and Resource Manager sign in as the current user. Only if "terraform plan" in
  # Cloud Shell fails to authenticate, name the OCI config profile to use (runbook step 4, option A).
  config_file_profile = var.config_file_profile != "" ? var.config_file_profile : null
}
