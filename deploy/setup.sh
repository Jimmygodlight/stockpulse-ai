#!/usr/bin/env bash
# Provision new resources only. Separate explicit opt-ins for testing and scheduling.
set -euo pipefail
cd "$(dirname "$0")/.."
project=${PROJECT_ID:-}
region=us-central1
job=stockpulse-v3

if [[ ! "$project" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ || "${ACCEPT_COSTS_FOR:-}" != "$project" ]]; then
    echo 'Set PROJECT_ID and ACCEPT_COSTS_FOR to the same billing-enabled project ID.' >&2
    exit 1
fi
case "${1:-}" in
    provision|test|schedule) ;;
    *) echo "Usage: bash deploy/setup.sh provision|test|schedule" >&2; exit 1 ;;
esac
cloud() { gcloud --project="$project" "$@"; }
if [[ "$(cloud billing projects describe "$project" --format='value(billingEnabled)')" != True ]]; then
    echo 'Could not confirm active billing. Stopping.' >&2
    exit 1
fi
bucket="gs://$project-$job"
runner="$job-worker@$project.iam.gserviceaccount.com"
invoker="$job-clock@$project.iam.gserviceaccount.com"
image="$region-docker.pkg.dev/$project/$job/refresh:v1"

case "$1" in
    provision)
        # Stage reviewed runtime files only. Never submit local web backups,
        # credentials, unrelated Python files or linked files to Cloud Build.
        stage=$(mktemp -d)
        trap 'rm -rf -- "$stage"' EXIT
        mkdir -p "$stage/forecast" "$stage/v3/web"
        for dir in deploy forecast v3 v3/web; do
            if [[ ! -d "$dir" || -L "$dir" ]]; then
                echo "Invalid build directory: $dir" >&2
                exit 1
            fi
        done
        sources=(
            deploy/Dockerfile deploy/refresh.py deploy/requirements.lock download_history.py
            forecast/{__init__,__main__,features,metrics,models,opening}.py
            v3/{__init__,__main__,model,portfolio,site,universe}.py
            v3/web/{app.js,index.html,style.css}
        )
        for file in "${sources[@]}"; do
            if [[ ! -f "$file" || -L "$file" ]]; then
                echo "Invalid build file: $file" >&2
                exit 1
            fi
            cp "$file" "$stage/${file#deploy/}"
        done
        cloud services enable run.googleapis.com artifactregistry.googleapis.com \
            cloudbuild.googleapis.com cloudscheduler.googleapis.com iam.googleapis.com storage.googleapis.com
        cloud storage buckets create "$bucket" --location="$region" \
            --uniform-bucket-level-access --public-access-prevention
        cloud iam service-accounts create "$job-worker"
        cloud iam service-accounts create "$job-clock"
        cloud storage buckets add-iam-policy-binding "$bucket" \
            --member="serviceAccount:$runner" --role=roles/storage.objectCreator
        cloud artifacts repositories create "$job" --repository-format=docker --location="$region"
        cloud builds submit "$stage" --tag="$image" --timeout=600s
        cloud run jobs create "$job" --region="$region" --image="$image" \
            --service-account="$runner" --set-env-vars="RESULT_BUCKET=${bucket#gs://}" \
            --tasks=1 --parallelism=1 --max-retries=0 --task-timeout=1200s --cpu=2 --memory=8Gi
        cloud run jobs add-iam-policy-binding "$job" --region="$region" \
            --member="serviceAccount:$invoker" --role=roles/run.invoker
        ;;
    test)
        cloud run jobs execute "$job" --region="$region" --wait
        ;;
    schedule)
        # 06:00 ET after each US weekday. The downloader excludes today's bar.
        cloud scheduler jobs create http "$job" --location="$region" \
            --schedule='0 6 * * 2-6' --time-zone=America/New_York --max-retry-attempts=0 \
            --uri="https://run.googleapis.com/v2/projects/$project/locations/$region/jobs/$job:run" \
            --http-method=POST --oauth-service-account-email="$invoker"
        ;;
esac
