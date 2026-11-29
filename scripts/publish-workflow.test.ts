import { expect, test } from "bun:test";

type Job = {
  if?: string;
  needs?: string | string[];
  uses?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
  outputs?: Record<string, string>;
  steps?: Step[];
};

type Step = Pick<Job, "if" | "uses" | "with" | "env"> & { name?: string; id?: string; run?: string };

type Workflow = {
  on: { push?: { branches?: string[]; paths?: string[]; "paths-ignore"?: string[] }; workflow_call?: unknown };
  jobs: Record<string, Job>;
};

async function readWorkflow(name: string) {
  const file = Bun.file(new URL(`../.github/workflows/${name}.yml`, import.meta.url));
  return Bun.YAML.parse(await file.text()) as Workflow;
}

const [publish, ci, translate] = await Promise.all([
  readWorkflow("publish"),
  readWorkflow("ci"),
  readWorkflow("auto-translate"),
]);

test("main pushes, including English copy changes, publish independently of Auto-translate after the CI gate passes", () => {
  expect(publish.on.push).toEqual({ branches: ["main"] });
  expect(publish.jobs.gate.needs).toBeUndefined();
  expect(publish.jobs.suites.needs).toBeUndefined();
  expect(publish.jobs.build.needs).toBeUndefined();
  expect(publish.jobs.publish.needs).toEqual(["gate", "build"]);
  expect(publish.jobs.publish.if).toBeUndefined();
  expect(publish.jobs.report).toMatchObject({ needs: "suites", if: "failure()" });

  const steps = publish.jobs.publish.steps ?? [];
  const tag = steps.findIndex((step) => step.run?.includes("docker buildx imagetools create"));
  expect(tag).toBeGreaterThanOrEqual(0);
  expect(steps[tag].if).toBeUndefined();
  const build = publish.jobs.build.steps ?? [];
  expect([...steps, ...build].some((step) => step.run?.includes("shared/i18n/en"))).toBe(false);
});

test("a successful Auto-translate follow-up passes its own SHA to the same publish workflow", () => {
  expect(translate.jobs.publish).toMatchObject({
    needs: "translate",
    uses: "./.github/workflows/publish.yml",
    with: { ref: "${{ needs.translate.outputs.sha }}" },
  });
  expect(translate.jobs.publish.if).toBeUndefined();
  expect(translate.jobs.translate.outputs?.sha).toBe("${{ steps.sync.outputs.sha }}");

  const sync = translate.jobs.translate.steps?.find((step) => step.id === "sync");
  expect(sync?.run).toMatch(/git push origin HEAD:main[\s\S]+sha=\$\(git rev-parse HEAD\)/);
  expect(publish.on.workflow_call).toBeDefined();
});

test("pushes and translation follow-ups check out the same revision for CI and for the image", () => {
  const chosenRef = "${{ inputs.ref || github.sha }}";
  expect(publish.jobs.gate).toMatchObject({
    uses: "./.github/workflows/ci.yml",
    with: { ref: chosenRef, suite: "gate" },
  });
  expect(publish.jobs.suites).toMatchObject({
    uses: "./.github/workflows/ci.yml",
    with: { ref: chosenRef, suite: "suites" },
  });
  expect(ci.jobs.check.if).toBe("inputs.suite != 'suites'");
  for (const [name, job] of Object.entries(ci.jobs)) {
    if (name !== "check") expect(job.if, name).toBe("inputs.suite != 'gate'");
  }
  expect(ci.on.workflow_call).toBeDefined();
  expect(ci.jobs.check.steps?.[0]).toMatchObject({ uses: expect.stringMatching(/^actions\/checkout@/) });
  expect(ci.jobs.check.steps?.[0].with?.ref).toBe("${{ inputs.ref }}");

  const steps = publish.jobs.build.steps ?? [];
  expect(steps[0]).toMatchObject({ uses: expect.stringMatching(/^actions\/checkout@/), with: { ref: chosenRef } });
  const meta = steps.find((step) => step.id === "meta");
  expect(meta?.run).toContain('echo "sha=$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"');
  const build = steps.find((step) => step.id === "build");
  expect(build?.with?.["build-args"]).toBe("GIT_SHA=${{ steps.meta.outputs.sha }}");
  expect(build?.with?.labels).toContain("org.opencontainers.image.revision=${{ steps.meta.outputs.sha }}");
  expect(build?.with?.outputs).toContain("push-by-digest=true");
  expect(publish.jobs.build.outputs?.digest).toBe("${{ steps.build.outputs.digest }}");

  const tag = publish.jobs.publish.steps?.find((step) => step.run?.includes("imagetools create"));
  expect(tag?.env).toMatchObject({ SHA: chosenRef, DIGEST: "${{ needs.build.outputs.digest }}" });
  expect(tag?.run).toContain('docker buildx imagetools create -t "$repo:$SHA" "$repo@$DIGEST"');
});

test("dev refs cannot reach production publishing through either workflow", () => {
  expect(publish.on.push?.branches).toEqual(["main"]);
  const mainOnly = "github.repository == 'sonosphere-fm/sonosphere' && github.ref == 'refs/heads/main'";
  expect(publish.jobs.gate.if).toBe(mainOnly);
  expect(publish.jobs.suites.if).toBe(mainOnly);
  expect(publish.jobs.build.if).toBe(mainOnly);
  expect(publish.jobs.publish.needs).toEqual(["gate", "build"]);
  expect(publish.jobs.publish.if).toBeUndefined();
  expect(translate.on.push?.branches).toEqual(["main"]);
  expect(translate.jobs.translate.if).toBe("github.ref == 'refs/heads/main'");

  const steps = publish.jobs.build.steps ?? [];
  expect(steps[1].run).toBe("git merge-base --is-ancestor HEAD refs/remotes/origin/main");
  expect(steps[1].if).toBeUndefined();
});
