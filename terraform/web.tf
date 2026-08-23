# Static index page listing transcripts by subject/date. The page itself is
# just a dumb renderer over transcripts/index.json (maintained by the
# transcribe Lambda) — the bucket is private via OAC, so the browser can't
# list it directly.
resource "aws_s3_object" "transcripts_index_page" {
  bucket       = local.website_bucket_name
  key          = "${var.transcripts_prefix}index.html"
  source       = "${path.module}/../web/transcripts-index.html"
  etag         = filemd5("${path.module}/../web/transcripts-index.html")
  content_type = "text/html; charset=utf-8"

  # Small, infrequently-viewed page — cheaper to revalidate on every load
  # than to remember to invalidate CloudFront each time it changes.
  cache_control = "no-cache"
}

# Password-protected page for editing a note's subject/text after the fact.
# Talks to the admin Lambda via the API Gateway routes in apigateway.tf.
# Not linked from the public index page — reachable only if you know the URL
# (and, to do anything, the admin_token).
resource "aws_s3_object" "admin_page" {
  bucket = local.website_bucket_name
  key    = "${var.transcripts_prefix}admin.html"
  # The API's execute-api URL isn't known until after the API Gateway
  # resources are created, so this page is templated in rather than copied
  # as a static file like transcripts_index_page above.
  content       = templatefile("${path.module}/../web/admin.html", { api_base_url = aws_apigatewayv2_api.discord.api_endpoint })
  content_type  = "text/html; charset=utf-8"
  cache_control = "no-cache"
}
