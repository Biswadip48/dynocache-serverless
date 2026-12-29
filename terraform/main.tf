data "http" "my_ip" {
  count = var.allowed_ssh_cidr == "" ? 1 : 0
  url   = "https://checkip.amazonaws.com"
}

locals {
  ssh_cidr = var.allowed_ssh_cidr != "" ? var.allowed_ssh_cidr : "${chomp(data.http.my_ip[0].response_body)}/32"
}

# Latest Ubuntu 24.04 LTS (Canonical's official account)
data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"]

  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"]
  }
}

resource "aws_key_pair" "dynocache" {
  key_name   = "dynocache"
  public_key = file(pathexpand(var.public_key_path))
}

# Only SSH is open, and only to your IP. The dashboard (5173) and control API
# (8000) are reached through an SSH tunnel, so nothing else is exposed.
resource "aws_security_group" "dynocache" {
  name        = "dynocache"
  description = "DynoCache: SSH from operator IP only"

  ingress {
    description = "SSH"
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = [local.ssh_cidr]
  }

  egress {
    description = "All outbound (apt, Docker Hub, GitHub, npm, PyPI)"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_instance" "dynocache" {
  ami                    = data.aws_ami.ubuntu.id
  instance_type          = var.instance_type
  key_name               = aws_key_pair.dynocache.key_name
  vpc_security_group_ids = [aws_security_group.dynocache.id]

  root_block_device {
    volume_size           = var.root_volume_gb
    volume_type           = "gp3"
    delete_on_termination = true
  }

  # replace() strips Windows line endings so the script still runs if the file was saved with CRLF.
  user_data = replace(templatefile("${path.module}/user_data.sh.tftpl", {
    repo_url    = var.repo_url
    repo_branch = var.repo_branch
  }), "\r\n", "\n")
  user_data_replace_on_change = true

  tags = {
    Name = "dynocache"
  }
}
