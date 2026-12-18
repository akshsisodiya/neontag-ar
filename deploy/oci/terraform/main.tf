# NeonTag AR on OCI Always Free: network, VM and reserved public IP (ADR-0025, runbook in docs/deployment.md).
#
# How the VM learns its own hostname (no dependency cycle):
#   The sslip.io hostname is derived from the reserved public IP, but the reserved IP can only be attached to
#   the VM's primary private IP, which exists only after the VM does. Passing the IP into user_data would make
#   the VM depend on the IP and the IP on the VM: a cycle. So the VM is created WITHOUT a public IP, Terraform
#   then attaches the reserved IP to the VM's primary private IP, and cloud-init (which waits for internet
#   access: without a public IP the VM has none) asks three IP echo services for its public address at first
#   boot and writes SITE_ADDRESS=<a-b-c-d>.sslip.io to /etc/neontag/env. If the VM is ever replaced, the
#   reserved IP moves to the new VM, so the hostname (and the installed PWA) stays the same.

locals {
  is_flex = length(regexall("\\.Flex$", var.instance_shape)) > 0
  # CPU architecture of the shape: VM.Standard.A1/A2 are Arm, every other shape here is x86.
  shape_arch = length(regexall("^VM\\.Standard\\.A[0-9]", var.instance_shape)) > 0 ? "aarch64" : "x86_64"
  ad_count   = length(data.oci_identity_availability_domains.ads.availability_domains)
  ad_name    = try(data.oci_identity_availability_domains.ads.availability_domains[var.availability_domain_number - 1].name, "")

  newest_ubuntu = try(data.oci_core_images.ubuntu.images[0].id, "")
  image_id      = var.image_ocid != "" ? var.image_ocid : local.newest_ubuntu

  user_data = templatefile("${path.module}/../cloud-init.yaml", {
    repo_url      = var.repo_url
    git_ref       = var.git_ref
    acme_email    = var.acme_email
    site_address  = var.site_address
    swap_size_gb  = var.swap_size_gb
    instance_name = "${var.name_prefix}-server"
  })

  tags = { "app" = "neontag-ar" }
}

data "oci_identity_availability_domains" "ads" {
  compartment_id = var.tenancy_ocid
}

# Newest Canonical Ubuntu 24.04 platform image that runs on the chosen shape (aarch64 for A1, x86_64 for E2).
# The regex keeps the standard images and skips "Minimal" and GPU variants.
data "oci_core_images" "ubuntu" {
  compartment_id           = var.compartment_ocid
  operating_system         = "Canonical Ubuntu"
  operating_system_version = "24.04"
  shape                    = var.instance_shape
  state                    = "AVAILABLE"
  sort_by                  = "TIMECREATED"
  sort_order               = "DESC"

  filter {
    name   = "display_name"
    values = ["^Canonical-Ubuntu-24\\.04-(aarch64-)?[0-9]{4}\\.[0-9]{2}\\.[0-9]{2}-[0-9]+$"]
    regex  = true
  }
}

# ------------------------------------------------------------------------------------------------------------
# Network: VCN, internet gateway, route table, security list, public subnet
# ------------------------------------------------------------------------------------------------------------
resource "oci_core_vcn" "main" {
  compartment_id = var.compartment_ocid
  display_name   = "${var.name_prefix}-vcn"
  cidr_blocks    = [var.vcn_cidr]
  dns_label      = var.name_prefix
  freeform_tags  = local.tags
}

resource "oci_core_internet_gateway" "main" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.main.id
  display_name   = "${var.name_prefix}-igw"
  enabled        = true
  freeform_tags  = local.tags
}

resource "oci_core_route_table" "public" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.main.id
  display_name   = "${var.name_prefix}-public-rt"
  freeform_tags  = local.tags

  route_rules {
    destination       = "0.0.0.0/0"
    destination_type  = "CIDR_BLOCK"
    network_entity_id = oci_core_internet_gateway.main.id
  }
}

resource "oci_core_security_list" "public" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.main.id
  display_name   = "${var.name_prefix}-public-sl"
  freeform_tags  = local.tags

  egress_security_rules {
    description = "All outbound traffic (package mirrors, git, Let's Encrypt)"
    destination = "0.0.0.0/0"
    protocol    = "all"
  }

  ingress_security_rules {
    description = "SSH from the administrator only"
    source      = var.admin_cidr
    protocol    = "6"
    tcp_options {
      min = 22
      max = 22
    }
  }

  ingress_security_rules {
    description = "HTTP (ACME challenge, redirect to HTTPS)"
    source      = "0.0.0.0/0"
    protocol    = "6"
    tcp_options {
      min = 80
      max = 80
    }
  }

  ingress_security_rules {
    description = "HTTPS (game + WebSocket)"
    source      = "0.0.0.0/0"
    protocol    = "6"
    tcp_options {
      min = 443
      max = 443
    }
  }

  dynamic "ingress_security_rules" {
    for_each = var.enable_http3 ? [1] : []
    content {
      description = "HTTP/3 (QUIC)"
      source      = "0.0.0.0/0"
      protocol    = "17"
      udp_options {
        min = 443
        max = 443
      }
    }
  }

  ingress_security_rules {
    description = "Path MTU discovery"
    source      = "0.0.0.0/0"
    protocol    = "1"
    icmp_options {
      type = 3
      code = 4
    }
  }

  ingress_security_rules {
    description = "Destination unreachable inside the VCN"
    source      = var.vcn_cidr
    protocol    = "1"
    icmp_options {
      type = 3
    }
  }
}

resource "oci_core_subnet" "public" {
  compartment_id             = var.compartment_ocid
  vcn_id                     = oci_core_vcn.main.id
  display_name               = "${var.name_prefix}-public"
  cidr_block                 = var.subnet_cidr
  dns_label                  = "public"
  route_table_id             = oci_core_route_table.public.id
  security_list_ids          = [oci_core_security_list.public.id]
  prohibit_public_ip_on_vnic = false
  freeform_tags              = local.tags
}

# ------------------------------------------------------------------------------------------------------------
# VM: game container + Caddy, set up by cloud-init
# ------------------------------------------------------------------------------------------------------------

# OCI can change a VM's shape in place only within one CPU architecture (the boot image is Arm or x86), and
# the new image is hidden by ignore_changes below. So a shape change across architectures (the E2.1.Micro
# fallback and back to A1.Flex) must rebuild the VM: this value changing triggers the replacement.
resource "terraform_data" "shape_arch" {
  input = local.shape_arch
}

resource "oci_core_instance" "game" {
  compartment_id      = var.compartment_ocid
  availability_domain = local.ad_name
  display_name        = "${var.name_prefix}-server"
  shape               = var.instance_shape
  freeform_tags       = local.tags

  dynamic "shape_config" {
    for_each = local.is_flex ? [1] : []
    content {
      ocpus         = var.instance_ocpus
      memory_in_gbs = var.instance_memory_gb
    }
  }

  source_details {
    source_type             = "image"
    source_id               = local.image_id
    boot_volume_size_in_gbs = var.boot_volume_size_gb
  }

  create_vnic_details {
    subnet_id        = oci_core_subnet.public.id
    display_name     = "${var.name_prefix}-vnic"
    hostname_label   = var.name_prefix
    assign_public_ip = false # the reserved IP below is attached instead
  }

  metadata = {
    ssh_authorized_keys = trimspace(var.ssh_public_key)
    user_data           = base64encode(local.user_data)
  }

  # The first-boot script does not use the instance metadata service; cloud-init uses the authenticated v2
  # endpoints. Turning off the legacy v1 endpoints keeps containers from reading user_data without a token.
  instance_options {
    are_legacy_imds_endpoints_disabled = true
  }

  preserve_boot_volume = false

  lifecycle {
    # A newer Ubuntu image, or an edited cloud-init / SSH key, must not silently rebuild the running server.
    # To rebuild on purpose: terraform apply -replace=oci_core_instance.game (the reserved IP moves over).
    ignore_changes = [source_details[0].source_id, metadata]
    # Switching between an Arm and an x86 shape rebuilds the VM (see terraform_data.shape_arch).
    replace_triggered_by = [terraform_data.shape_arch]

    precondition {
      condition     = local.ad_name != ""
      error_message = "availability_domain_number is ${var.availability_domain_number}, but this region has ${local.ad_count} availability domain(s) (Mumbai has 1): use a number from 1 to ${local.ad_count}."
    }

    precondition {
      condition     = local.image_id != ""
      error_message = "No Canonical Ubuntu 24.04 image found for this shape in this region; set image_ocid."
    }
  }
}

# The VM's primary private IP (the reserved public IP attaches to it).
data "oci_core_private_ips" "game_primary" {
  subnet_id  = oci_core_subnet.public.id
  ip_address = oci_core_instance.game.private_ip
}

resource "oci_core_public_ip" "game" {
  compartment_id = var.compartment_ocid
  display_name   = "${var.name_prefix}-reserved-ip"
  lifetime       = "RESERVED"
  private_ip_id  = data.oci_core_private_ips.game_primary.private_ips[0].id
  freeform_tags  = local.tags
}
