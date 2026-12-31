# Lambda creates its log group on first use and keeps the logs forever.
# Managing the groups here lets them expire.
resource "aws_cloudwatch_log_group" "lambda" {
  for_each = toset(["admin", "discord-interaction", "transcribe"])

  name              = "/aws/lambda/${var.project_name}-${each.key}"
  retention_in_days = var.log_retention_days

  tags = {
    Name = "${var.project_name}-${each.key}-logs"
  }
}
