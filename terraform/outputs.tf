locals {
  # Private key sits next to the .pub; quoted because Windows home paths can contain spaces.
  ssh_key = "\"${trimsuffix(pathexpand(var.public_key_path), ".pub")}\""
  ssh     = "ssh -i ${local.ssh_key} ubuntu@${aws_instance.dynocache.public_ip}"
}

output "public_ip" {
  value = aws_instance.dynocache.public_ip
}

output "ssh_command" {
  value = local.ssh
}

output "tunnel_command" {
  description = "Run this, then open http://localhost:5173 in your browser."
  value       = "ssh -i ${local.ssh_key} -N -L 5173:localhost:5173 -L 8000:localhost:8000 ubuntu@${aws_instance.dynocache.public_ip}"
}

output "watch_setup_log" {
  value = "${local.ssh} 'sudo tail -f /var/log/dynocache-setup.log'"
}
