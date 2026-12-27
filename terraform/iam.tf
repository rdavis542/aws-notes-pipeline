data "aws_iam_policy_document" "lambda_assume_role" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

# --- discord-interaction Lambda role ---
# Only needs to write photos into the raw-images bucket.
resource "aws_iam_role" "discord_interaction" {
  name               = "${var.project_name}-discord-interaction"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume_role.json
}

resource "aws_iam_role_policy_attachment" "discord_interaction_logs" {
  role       = aws_iam_role.discord_interaction.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

data "aws_iam_policy_document" "discord_interaction" {
  statement {
    sid       = "PutRawImages"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.raw_images.arn}/*"]
  }

  statement {
    # Discord requires an ACK within 3 seconds. The handler responds
    # immediately with a deferred message and re-invokes itself
    # asynchronously to do the slow work (download + S3 upload), then
    # edits the original message via Discord's webhook API.
    sid       = "SelfInvokeForDeferredFollowup"
    actions   = ["lambda:InvokeFunction"]
    resources = ["arn:aws:lambda:${var.region}:${data.aws_caller_identity.current.account_id}:function:${var.project_name}-discord-interaction"]
  }
}

resource "aws_iam_role_policy" "discord_interaction" {
  name   = "${var.project_name}-discord-interaction"
  role   = aws_iam_role.discord_interaction.id
  policy = data.aws_iam_policy_document.discord_interaction.json
}

# --- transcribe Lambda role ---
# Reads raw photos, calls Textract, writes transcripts into the website
# bucket's transcripts/ prefix only, and invalidates just that distribution.
resource "aws_iam_role" "transcribe" {
  name               = "${var.project_name}-transcribe"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume_role.json
}

resource "aws_iam_role_policy_attachment" "transcribe_logs" {
  role       = aws_iam_role.transcribe.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

data "aws_iam_policy_document" "transcribe" {
  statement {
    sid       = "ReadRawImages"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.raw_images.arn}/*"]
  }

  statement {
    sid       = "ReadWriteTranscripts"
    actions   = ["s3:PutObject", "s3:GetObject"]
    resources = [local.website_transcripts_arn]
  }

  statement {
    # GetObject on a key that doesn't exist yet (e.g. index.json before the
    # first note) returns AccessDenied instead of NoSuchKey without this —
    # S3 won't confirm or deny an object's existence to a caller that can't
    # list. Scoped to the transcripts/ prefix only, not the whole bucket.
    sid       = "ListTranscriptsPrefix"
    actions   = ["s3:ListBucket"]
    resources = [local.website_bucket_arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["${var.transcripts_prefix}*"]
    }
  }

  statement {
    sid       = "DetectHandwriting"
    actions   = ["textract:DetectDocumentText"]
    resources = ["*"] # Textract does not support resource-level permissions
  }

  statement {
    sid       = "InvalidateWebsiteDistribution"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = [local.website_cloudfront_distribution_arn]
  }
}

resource "aws_iam_role_policy" "transcribe" {
  name   = "${var.project_name}-transcribe"
  role   = aws_iam_role.transcribe.id
  policy = data.aws_iam_policy_document.transcribe.json
}

# --- admin Lambda role ---
# Lists/reads/edits transcripts and their index; never touches raw images or
# calls Textract.
resource "aws_iam_role" "admin" {
  name               = "${var.project_name}-admin"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume_role.json
}

resource "aws_iam_role_policy_attachment" "admin_logs" {
  role       = aws_iam_role.admin.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

data "aws_iam_policy_document" "admin" {
  statement {
    sid       = "ReadAdminToken"
    actions   = ["ssm:GetParameter"]
    resources = [aws_ssm_parameter.admin_token.arn]
  }

  statement {
    sid       = "ReadWriteDeleteTranscripts"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = [local.website_transcripts_arn]
  }

  statement {
    # Same rationale as transcribe's ListTranscriptsPrefix: GetObject on a
    # missing key returns AccessDenied instead of NoSuchKey without this.
    sid       = "ListTranscriptsPrefix"
    actions   = ["s3:ListBucket"]
    resources = [local.website_bucket_arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["${var.transcripts_prefix}*"]
    }
  }

  statement {
    sid       = "InvalidateWebsiteDistribution"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = [local.website_cloudfront_distribution_arn]
  }
}

resource "aws_iam_role_policy" "admin" {
  name   = "${var.project_name}-admin"
  role   = aws_iam_role.admin.id
  policy = data.aws_iam_policy_document.admin.json
}
