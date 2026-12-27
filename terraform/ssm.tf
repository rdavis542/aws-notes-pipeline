# Bearer token for the admin API. Written with a write-only argument so the
# value never lands in Terraform state or plan files — CI uploads the plan as
# a build artifact, and this repository is public.
resource "aws_ssm_parameter" "admin_token" {
  name        = "/${var.project_name}/admin-token"
  description = "Bearer token required by the notes admin API"
  type        = "SecureString"

  value_wo         = var.admin_token
  value_wo_version = var.admin_token_version

  tags = {
    Name = "${var.project_name}-admin-token"
  }
}
