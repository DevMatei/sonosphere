import { expect, test } from "bun:test";

type Job = {
  if?: string;
  needs?: string | string[];
  uses?: string;
  with?: { ref: string };
  outputs?: { sha: string };
  steps?: Step[];
};

type Step = Pick<Job, "if" | "uses" | "with"> & { name?: string; id?: string; run?: string };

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

test("main pushes, including English copy changes, publish independently of Auto-translate after CI passes", () => {
  expect(publish.on.push).toEqual({ branches: ["main"] });
  expect(publish.jobs.check.needs).toBeUndefined();
  expect(publish.jobs.publish.needs).toBe("check");
  expect(publish.jobs.publish.if).toBeUndefined();

  const steps = publish.jobs.publish.steps ?? [];
  const buildAndPush = steps.findIndex((step) => step.run?.includes('docker push "$image"'));
  expect(buildAndPush).toBeGreaterThan(0);
  expect(steps[buildAndPush].if).toBeUndefined();
  expect(steps.slice(0, buildAndPush).some((step) => step.run?.includes("shared/i18n/en"))).toBe(false);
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
  expect(publish.jobs.check).toMatchObject({ uses: "./.github/workflows/ci.yml", with: { ref: chosenRef } });
  expect(ci.on.workflow_call).toBeDefined();
  expect(ci.jobs.check.steps?.[0]).toMatchObject({ uses: expect.stringMatching(/^actions\/checkout@/) });
  expect(ci.jobs.check.steps?.[0].with?.ref).toBe("${{ inputs.ref }}");

  const steps = publish.jobs.publish.steps ?? [];
  expect(steps[0]).toMatchObject({ uses: expect.stringMatching(/^actions\/checkout@/), with: { ref: chosenRef } });
  const build = steps.find((step) => step.run?.includes("docker build"));
  expect(build?.run).toContain("sha=$(git rev-parse HEAD)");
  expect(build?.run).toContain("image=ghcr.io/sonosphere-fm/sonosphere:$sha");
  expect(build?.run).toContain('"GIT_SHA=$sha"');
  expect(build?.run).toContain('docker push "$image"');
});

test("dev refs cannot reach production publishing through either workflow", () => {
  expect(publish.on.push?.branches).toEqual(["main"]);
  expect(publish.jobs.check.if).toBe(
    "github.repository == 'sonosphere-fm/sonosphere' && github.ref == 'refs/heads/main'"
  );
  expect(publish.jobs.publish.needs).toBe("check");
  expect(publish.jobs.publish.if).toBeUndefined();
  expect(translate.on.push?.branches).toEqual(["main"]);
  expect(translate.jobs.translate.if).toBe("github.ref == 'refs/heads/main'");

  const steps = publish.jobs.publish.steps ?? [];
  expect(steps[1].run).toBe("git merge-base --is-ancestor HEAD refs/remotes/origin/main");
  expect(steps[1].if).toBeUndefined();
});
