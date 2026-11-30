# Exit successfully only when the entire diff is documentation or presentation assets.
docs_only() {
  git diff --quiet --no-renames "$1" "$2" -- . \
    ':(exclude,top)AGENTS.md' \
    ':(exclude,top)CONTRIBUTING.md' \
    ':(exclude,top)DESIGN.md' \
    ':(exclude,top)README.md' \
    ':(exclude,top)SECURITY.md' \
    ':(exclude,top,glob)deploy/**/*.md' \
    ':(exclude,top).github/ISSUE_TEMPLATE' \
    ':(exclude,top).github/PULL_REQUEST_TEMPLATE.md' \
    ':(exclude,top)brand/logo-on-blue.svg' \
    ':(exclude,top)brand/logo.svg' \
    ':(exclude,top)brand/mark.svg' \
    ':(exclude,top)brand/readme-banner.svg' \
    ':(exclude,top)brand/wordmark.svg'
}
