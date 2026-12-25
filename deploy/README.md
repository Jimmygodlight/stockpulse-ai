# Optional private Google Cloud refresh

Local runs need no cloud project. This setup creates paid resources in
`us-central1`. It requires existing billing. Builds, tests and recurring runs
can consume credits automatically. Set a budget alert before
provisioning. Alerts do **not** cap spending.

This optional V3 image installs a [hash-locked set of Python 3.12 wheels](requirements.lock) on Linux x86-64. To refresh it, review [the inputs](requirements.txt), run the command at the top of the lock from the repository root, then audit and test the result. The upload uses an explicit source list in `setup.sh`. Keep that list and its tests in sync when adding runtime files. Review the base image and system packages separately.

Use a dedicated project with billing active, a current authenticated Google Cloud
CLI and a clean repository checkout. The operator needs permission to read
billing status, enable APIs, create the resources below, manage their IAM bindings,
act as the two service accounts and submit builds. Check that the project's Cloud
Build identity can read staged sources, write logs and push to Artifact Registry.
Review project IAM since inherited project permissions still apply.

From the repository root, run each step separately. Replace both placeholders.
The script explicitly selects this project on every command.

```bash
export PROJECT_ID='your-project-id'
export ACCEPT_COSTS_FOR='your-project-id'
bash deploy/setup.sh provision
```

Provisioning enables APIs, creates a private bucket with public access prevention,
builds the image and creates a Cloud Run Job. It does not start a refresh.
The worker can create objects in that bucket. A separate scheduler identity can
invoke this one job. No downloaded prices, local results or service account keys
are required in the build. Check the contents of `v3/web` before submitting.
This is a one-time setup. If provisioning fails, inspect the resources already
created and resume from the failed command after resolving permissions or IAM
propagation delays. Resource creation stops on name conflicts.

Run one paid test and inspect Cloud Run logs and the resulting dashboard first.

```bash
bash deploy/setup.sh test
gcloud --project="$PROJECT_ID" storage ls "gs://$PROJECT_ID-stockpulse-v3/snapshots/*/index.html"
```

Use the timestamped directory from a successful execution to download a complete
snapshot. An authorized reader needs permission to list and read bucket objects.
The last file written is `index.html`. A missing file indicates an incomplete run.

```bash
gcloud --project="$PROJECT_ID" storage cp --recursive \
  "gs://$PROJECT_ID-stockpulse-v3/snapshots/REPLACE_WITH_RUN_DIRECTORY" .
python -m http.server 8765 --bind 127.0.0.1 --directory REPLACE_WITH_RUN_DIRECTORY
```

Open `http://127.0.0.1:8765/`. To opt into recurring charges after the test, run the following command.

```bash
bash deploy/setup.sh schedule
unset ACCEPT_COSTS_FOR
```

The schedule runs at 06:00 New York time Tuesday through Saturday. Each run
downloads the full current universe since 2015 into temporary storage, excluding
today's incomplete session. Market holidays can produce duplicate dates.
Data provider throttling can interrupt runs. Confirm your rights to automated
data access and monitor Cloud Run executions for errors. Scheduler success only
confirms submission.

Each scheduled execution has one task, zero configured retries and a 20-minute
timeout. At 2 vCPU and 8 GiB that allows up to 2,400 vCPU-seconds and 9,600
GiB-seconds per attempt. Check regional pricing, including Cloud Build, staging,
registry, Scheduler, logging, network and storage. Snapshots accumulate until
deleted. Choose a bucket lifecycle policy appropriate for your retention needs.

The following command pauses recurring refreshes.

```bash
gcloud --project="$PROJECT_ID" scheduler jobs pause stockpulse-v3 --location=us-central1
```

Pausing leaves running tasks and storage intact. To retire the deployment,
archive required snapshots, then remove the Scheduler entry, Run job, dedicated
Artifact Registry repository, results bucket and two job accounts. Review
Cloud Build staging objects and logs separately. Leave shared resources intact.
