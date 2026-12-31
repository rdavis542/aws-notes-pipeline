# Lambda creates its log group on first use and keeps the logs forever.
# Managing the groups here lets them expire.
locals {
  lambda_log_groups = toset(["admin", "discord-interaction", "transcribe"])
}

resource "aws_cloudwatch_log_group" "lambda" {
  for_each = local.lambda_log_groups

  name              = "/aws/lambda/${var.project_name}-${each.key}"
  retention_in_days = var.log_retention_days

  tags = {
    Name = "${var.project_name}-${each.key}-logs"
  }
}

# Lambda had already created these groups, so adopt them instead of failing to
# create them. Delete this block after the first apply: it would break a deploy
# to a new account, where the groups don't exist yet.
import {
  for_each = local.lambda_log_groups
  to       = aws_cloudwatch_log_group.lambda[each.key]
  id       = "/aws/lambda/${var.project_name}-${each.key}"
}
