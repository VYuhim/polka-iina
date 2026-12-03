#!/usr/bin/env bash
set -euo pipefail
# Include drafts so an interrupted upload can resume. API errors must fail the job.
gh api --paginate --slurp "repos/$GITHUB_REPOSITORY/releases?per_page=100" |
  jq -c --arg tag "$1" 'first(.[][] | select(.tag_name == $tag)) // null'
