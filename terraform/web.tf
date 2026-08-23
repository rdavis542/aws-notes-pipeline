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
