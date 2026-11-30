#!/usr/bin/env bash
set -euo pipefail

name="corelate-base-v1-$BASE-$EVIDENCE_VARIANT"
runs=$(gh api --method GET --paginate "repos/$GITHUB_REPOSITORY/actions/workflows/base-evidence.yml/runs" \
  -f branch="$BASE_BRANCH" -f head_sha="$BASE" -f event=push -f status=success -F per_page=100)
run_ids=$(jq -r --arg repo "$GITHUB_REPOSITORY" --arg base "$BASE" --arg branch "$BASE_BRANCH" '
  .workflow_runs[]
  | select(.head_sha == $base and .head_branch == $branch and .event == "push" and .conclusion == "success")
  | select(.repository.full_name == $repo and .head_repository.full_name == $repo)
  | .id' <<< "$runs")

while IFS= read -r run_id; do
  if [ -z "$run_id" ]; then continue; fi
  artifacts=$(gh api --method GET --paginate "repos/$GITHUB_REPOSITORY/actions/runs/$run_id/artifacts" \
    -f name="$name" -F per_page=100)
  artifact_id=$(jq -rs --arg name "$name" '
    [.[].artifacts[] | select(.name == $name and .expired == false)] | first | .id // empty' <<< "$artifacts")
  if [ -n "$artifact_id" ]; then
    printf 'run_id=%s\nartifact_id=%s\nartifact_name=%s\n' "$run_id" "$artifact_id" "$name" >> "$GITHUB_OUTPUT"
    printf 'Using artifact %s from trusted base run %s.\n' "$artifact_id" "$run_id"
    exit 0
  fi
done <<< "$run_ids"

printf 'No verified producer artifact for %s on %s. Full CI remains required.\n' "$BASE" "$BASE_BRANCH"
