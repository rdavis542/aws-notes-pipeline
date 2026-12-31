variable "region" {
  description = "AWS region"
  type        = string
  default     = "us-east-1"
}

variable "project_name" {
  description = "Name prefix used for resource naming"
  type        = string
  default     = "notes-pipeline"
}

variable "discord_public_key" {
  description = "Discord Application's Public Key, used to verify interaction request signatures (Developer Portal > General Information). Not a secret — it only verifies signatures, it cannot forge them — so it's safe to default here rather than pass through CI secrets plumbing."
  type        = string
  default     = "cddda14317eaeda2763d624c4df5b2047c8c1e132dacd5c1f8fc9d77966f0882"
}

variable "discord_application_id" {
  description = "Discord Application ID, used to build the interaction webhook URL for deferred follow-up messages. Not a secret — it's the same ID visible in the invite link and API paths."
  type        = string
  default     = "1538725606743736330"
}

variable "discord_allowed_user_ids" {
  description = "Discord user IDs allowed to run /note. Use the numeric ID, not the username, which can change hands. Not a secret. An empty list refuses everyone."
  type        = list(string)
  default     = ["804179468556959755"]

  validation {
    condition     = alltrue([for id in var.discord_allowed_user_ids : can(regex("^[0-9]{17,20}$", id))])
    error_message = "Each entry must be a numeric Discord user ID (17 to 20 digits), not a username."
  }
}

variable "raw_image_retention_days" {
  description = "Number of days to retain raw uploaded photos before S3 expires them"
  type        = number
  default     = 30
}

variable "log_retention_days" {
  description = "Days to keep the Lambda functions' logs"
  type        = number
  default     = 90
}

variable "transcripts_prefix" {
  description = "Key prefix in the website bucket where transcript .txt files are written"
  type        = string
  default     = "transcripts/"
}

variable "lambda_runtime" {
  description = "Node.js runtime used by all Lambda functions"
  type        = string
  default     = "nodejs24.x"
}

variable "website_state_bucket" {
  description = "S3 bucket holding the aws-static-site project's Terraform state"
  type        = string
  default     = "tf-state-replication-source-350726165848"
}

variable "website_state_key" {
  description = "State file key for the aws-static-site project, within website_state_bucket"
  type        = string
  default     = "terraform-aws-static-site.tfstate"
}

variable "website_state_region" {
  description = "Region of the S3 backend holding the aws-static-site project's Terraform state"
  type        = string
  default     = "us-east-2"
}

variable "admin_token" {
  description = "Bearer token required by the admin API (list/edit notes). A secret you generate once, e.g. `openssl rand -hex 32` — anyone with it can edit any note, so it has no default and must be supplied via a .tfvars file or CI secret. Ephemeral, so Terraform never writes it to state or plan files."
  type        = string
  sensitive   = true
  ephemeral   = true
}

variable "admin_token_version" {
  description = "Increase by one whenever admin_token changes. Terraform can't see changes to a write-only value, so this is what triggers the update."
  type        = number
  default     = 1
}

variable "admin_allowed_origin" {
  description = "Origin allowed to call the admin API via CORS (the admin page's own origin)"
  type        = string
  default     = "https://rdconsult.ing"
}
