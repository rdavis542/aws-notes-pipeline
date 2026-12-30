# HTTP API — the interactions endpoint Discord calls for the /note slash
# command, plus (reusing the same API) the admin routes for editing notes
# after the fact. CORS here only affects the admin routes; Discord's
# server-to-server POST to /interactions is unaffected.
resource "aws_apigatewayv2_api" "discord" {
  name          = "${var.project_name}-discord"
  protocol_type = "HTTP"

  cors_configuration {
    allow_origins = [var.admin_allowed_origin]
    allow_methods = ["GET", "PUT", "DELETE", "OPTIONS"]
    allow_headers = ["authorization", "content-type"]
  }

  tags = {
    Name = "${var.project_name}-discord"
  }
}

resource "aws_apigatewayv2_integration" "discord_interaction" {
  api_id                 = aws_apigatewayv2_api.discord.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.discord_interaction.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "discord_interaction" {
  api_id    = aws_apigatewayv2_api.discord.id
  route_key = "POST /interactions"
  target    = "integrations/${aws_apigatewayv2_integration.discord_interaction.id}"
}

resource "aws_apigatewayv2_integration" "admin" {
  api_id                 = aws_apigatewayv2_api.discord.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.admin.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "admin_list" {
  api_id    = aws_apigatewayv2_api.discord.id
  route_key = "GET /admin/notes"
  target    = "integrations/${aws_apigatewayv2_integration.admin.id}"
}

resource "aws_apigatewayv2_route" "admin_get" {
  api_id    = aws_apigatewayv2_api.discord.id
  route_key = "GET /admin/notes/{key+}"
  target    = "integrations/${aws_apigatewayv2_integration.admin.id}"
}

resource "aws_apigatewayv2_route" "admin_put" {
  api_id    = aws_apigatewayv2_api.discord.id
  route_key = "PUT /admin/notes/{key+}"
  target    = "integrations/${aws_apigatewayv2_integration.admin.id}"
}

resource "aws_apigatewayv2_route" "admin_delete_note" {
  api_id    = aws_apigatewayv2_api.discord.id
  route_key = "DELETE /admin/notes/{key+}"
  target    = "integrations/${aws_apigatewayv2_integration.admin.id}"
}

resource "aws_apigatewayv2_route" "admin_delete_subject" {
  api_id    = aws_apigatewayv2_api.discord.id
  route_key = "DELETE /admin/subjects/{slug}"
  target    = "integrations/${aws_apigatewayv2_integration.admin.id}"
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.discord.id
  name        = "$default"
  auto_deploy = true

  # Far above personal use. Caps what a flood of requests can cost.
  default_route_settings {
    throttling_rate_limit  = 10 # requests per second
    throttling_burst_limit = 20
  }
}
