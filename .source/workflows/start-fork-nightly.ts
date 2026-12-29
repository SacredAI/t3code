import { defineWorkflow, manual, schedule } from "@tanstack-source/ci";

// Starts GitHub's Fork nightly once per new upstream nightly or stable release, because GitHub
// drops most of that workflow's hourly schedule. The builds stay there: Source has no macOS
// runners, and refuses release files over 100 MiB.
export default defineWorkflow("start-fork-nightly", {
  on: [schedule("*/15 * * * *"), manual()],
}).job("start", {
  environment: "nightly",
  secrets: { FORK_NIGHTLY_TOKEN: {} },
  egress: ["api.github.com"],
  timeoutMinutes: 5,
  steps: [
    {
      name: "Start the build of a new upstream release",
      run: `
        github() { curl -sS --fail-with-body -H "Authorization: Bearer $FORK_NIGHTLY_TOKEN" "$@"; }
        nightly=https://api.github.com/repos/SacredAI/t3code/actions/workflows/fork-nightly.yml

        newest="$(github "https://api.github.com/repos/pingdotgg/t3code/releases?per_page=30" | jq -r '
          map(select((.draft | not) and (.tag_name | test("^v[0-9]+[.][0-9]+[.][0-9]+(-nightly[.].+)?$"))))
          | max_by(.published_at) // error("Found no upstream nightly or stable release.")
          | .tag_name + " " + .published_at')"
        read -r tag published <<<"$newest"

        runs="$(github "$nightly/runs?per_page=1&created=%3E%3D$published" | jq .total_count)"
        if [ "$runs" -gt 0 ]; then
          echo "$tag already has a run."
        else
          github "$nightly/dispatches" -d '{"ref":"main"}'
          echo "Started the build of $tag."
        fi
      `,
    },
  ],
});
