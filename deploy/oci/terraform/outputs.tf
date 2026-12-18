locals {
  public_ip = oci_core_public_ip.game.ip_address
  hostname  = var.site_address != "" ? var.site_address : "${replace(local.public_ip, ".", "-")}.sslip.io"
}

output "public_ip" {
  description = "Reserved public IP of the game server (kept while this stack exists)."
  value       = local.public_ip
}

output "game_url" {
  description = "Open this on the phones (works once the first boot has finished, ~10-20 minutes after apply)."
  value       = "https://${local.hostname}"
}

output "healthz_url" {
  description = "Health check."
  value       = "https://${local.hostname}/healthz"
}

output "ssh_command" {
  description = "Log in to the VM (from an address inside admin_cidr). Assumes the private key is ~/.ssh/neontag as in the runbook; change the -i path if yours is elsewhere."
  value       = "ssh -i ~/.ssh/neontag ubuntu@${local.public_ip}"
}

output "first_boot_log_command" {
  description = "Follow the first-boot setup."
  value       = "ssh -i ~/.ssh/neontag ubuntu@${local.public_ip} sudo tail -f /var/log/neontag-bootstrap.log"
}

output "instance_id" {
  description = "OCID of the VM."
  value       = oci_core_instance.game.id
}

output "image_name" {
  description = "Image the VM was created from (newest Ubuntu 24.04 for the shape at first apply)."
  value       = var.image_ocid != "" ? var.image_ocid : try(data.oci_core_images.ubuntu.images[0].display_name, "")
}
