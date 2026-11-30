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
  expect(publish.jobs.gate.needs).toBe("changes");
  expect(publish.jobs.suites.needs).toBe("gate");
  expect(publish.jobs.build.needs).toBe("changes");
  expect(publish.jobs.publish).toBeUndefined();
  expect(publish.jobs.report).toMatchObject({ needs: "suites", if: "failure() && needs.suites.result == 'failure'" });

  const build = publish.jobs.build.steps ?? [];
  const tag = build.at(-1);
  expect(tag?.name).toBe("Tag the image once the CI gate passes");
  expect(tag?.if).toBeUndefined();
  expect(build.some((step) => step.run?.includes("shared/i18n/en"))).toBe(false);
});

test("a successful Auto-translate follow-up passes its own SHA to the same publish workflow", () => {
  expect(translate.jobs.publish).toMatchObject({
    needs: "translate",
    uses: "./.github/workflows/publish.yml",
    with: { ref: "${{ needs.translate.outputs.sha }}" },
  });
  expect(translate.jobs.publish.if).toBe("needs.translate.outputs.sha != ''");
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
  for (const name of ["check", "unit-tests", "migrations"]) {
    expect(ci.jobs[name].if, name).toContain("inputs.suite != 'suites'");
  }
  expect(ci.on.workflow_call).toBeDefined();
  expect(ci.jobs.check.steps?.[0]).toMatchObject({ uses: expect.stringMatching(/^actions\/checkout@/) });
  expect(ci.jobs.check.steps?.[0].with?.ref).toBe("${{ inputs.ref }}");

  const steps = publish.jobs.build.steps ?? [];
  const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
  expect(checkout?.with?.ref).toBe(chosenRef);
  const meta = steps.find((step) => step.id === "meta");
  expect(meta?.run).toContain('echo "sha=$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"');
  const build = steps.find((step) => step.id === "build");
  expect(build?.env?.SHA).toBe("${{ steps.meta.outputs.sha }}");
  expect(build?.run).toContain('--env "SENTRY_RELEASE=$SHA"');
  expect(build?.run).toContain('--label "org.opencontainers.image.revision=$SHA"');
  expect(build?.run).toContain('echo "digest=${ref#*@}" >> "$GITHUB_OUTPUT"');

  const tag = steps.at(-1);
  expect(tag?.env).toMatchObject({ SHA: chosenRef, DIGEST: "${{ steps.build.outputs.digest }}" });
  expect(tag?.run).toMatch(
    /select\(\.name \| endswith\("gate \/ summary"\)\)[\s\S]+\[ "\$state" = success \][\s\S]+-X PUT[^\n]+\n[^\n]+"\$registry\/\$SHA"/
  );
});

test("dev refs cannot reach production publishing through either workflow", () => {
  expect(publish.on.push?.branches).toEqual(["main"]);
  const mainOnly = "github.repository == 'sonosphere-fm/sonosphere' && github.ref == 'refs/heads/main'";
  const botGuard = "(github.event_name != 'push' || github.event.head_commit.author.name != 'sonosphere-bot')";
  expect(publish.jobs.gate.if).toContain(mainOnly);
  expect(publish.jobs.suites.if).toBe(mainOnly);
  expect(publish.jobs.build.if).toContain(mainOnly);
  expect(publish.jobs.gate.if).toContain(botGuard);
  expect(publish.jobs.build.if).toContain(botGuard);
  expect(translate.on.push?.branches).toEqual(["main"]);
  expect(translate.jobs.translate.if).toBe(`github.ref == 'refs/heads/main' && ${botGuard}`);

  const steps = publish.jobs.build.steps ?? [];
  const verify = steps[steps.findIndex((step) => step.uses?.startsWith("actions/checkout@")) + 1];
  expect(verify?.run).toBe("git merge-base --is-ancestor HEAD refs/remotes/origin/main");
  expect(verify?.if).toBeUndefined();
});
