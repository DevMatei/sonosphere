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
  expect(publish.jobs.suites.needs).toBe("changes");
  expect(publish.jobs.build.needs).toBe("changes");
  expect(publish.jobs.build.if).toContain("inputs.ref != '' ||");
  expect(publish.jobs.publish.needs).toEqual(["gate", "suites", "build"]);
  expect(publish.jobs.report).toMatchObject({ needs: "suites", if: "failure() && needs.suites.result == 'failure'" });

  const build = publish.jobs.build.steps ?? [];
  expect(build.at(-2)?.name).toBe("Smoke test the packaged image");
  expect(build.at(-1)?.uses).toBe("actions/upload-artifact@v4");
  expect(build.at(-1)?.with?.path).toBe("${{ runner.temp }}/app-image.tar");
  expect(publish.jobs.build.outputs?.["image-name"]).toBe(build.at(-1)?.with?.name);
  expect(publish.jobs.publish.steps?.[0]?.with?.name).toBe("${{ needs.build.outputs.image-name }}");
  expect(build.some((step) => step.run?.includes("docker push"))).toBe(false);
});

test("Auto-translate rebuilds only a verified catalog-only child of a published revision", () => {
  expect(translate.jobs.publish).toMatchObject({
    needs: "translate",
    uses: "./.github/workflows/publish.yml",
    with: { ref: "${{ needs.translate.outputs.sha }}" },
  });
  expect(translate.jobs.publish.if).toBe("${{ !cancelled() && needs.translate.outputs.sha != '' }}");
  expect(translate.jobs.translate.outputs?.sha).toBe("${{ steps.sync.outputs.sha }}");

  const sync = translate.jobs.translate.steps?.find((step) => step.id === "sync");
  expect(sync?.run).toMatch(/git push origin HEAD:main[\s\S]+sha=\$\(git rev-parse HEAD\)/);
  expect(sync?.if).toBe("steps.changes.outputs.catalogs == 'true'");
  const localeCheck = translate.jobs.translate.steps?.find((step) => step.run === "bun run typecheck:locales");
  expect(localeCheck?.if).toBe(sync?.if);
  expect(publish.on.workflow_call).toBeDefined();
  const verify = publish.jobs.build.steps?.find((step) => step.name === "Verify the translation-only revision");
  expect(verify?.if).toBe("inputs.ref != ''");
  expect(verify?.run).toContain("git rev-list --parents -n 1 HEAD");
  expect(verify?.run).toContain("shared/i18n/*/*.ts");
  expect(publish.jobs.build.steps?.at(-2)?.if).toBe("inputs.ref == ''");
  const parent = publish.jobs.publish.steps?.at(-2);
  expect(parent?.if).toBe("inputs.ref != ''");
  expect(parent?.run).toContain("docker manifest inspect");
});

test("the browser suite caches Chromium on the runner and requires test results", () => {
  const browser = ci.jobs.browser as Job & { container?: string };
  expect(browser.container).toBeUndefined();
  expect(browser.steps?.some((step) => step.uses === "./.github/actions/setup-ci")).toBe(true);
  const cache = browser.steps?.find((step) => step.id === "chromium");
  expect(cache?.with?.key).toContain("hashFiles('e2e/bun.lock')");
  const install = browser.steps?.find((step) => step.name === "Install Chromium headless shell");
  expect(install?.if).toBe("steps.chromium.outputs.cache-hit != 'true'");
  expect(install?.run).toContain("install --only-shell chromium");
  expect(browser.steps?.some((step) => step.run?.includes("install --with-deps"))).toBe(false);
  const tests = browser.steps?.find((step) => step.id === "tests");
  expect(tests?.run).toContain("node e2e/node_modules/@playwright/test/cli.js test");
  expect(tests?.run).toContain("test -s junit.xml");
  expect(tests?.run).toContain("grep -q '<testcase ' junit.xml");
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
  expect(steps.some((step) => step.uses === "./.github/actions/setup-ci")).toBe(true);
  const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
  expect(checkout?.with?.ref).toBe(chosenRef);
  const meta = steps.find((step) => step.id === "meta");
  expect(meta?.run).toContain('echo "sha=$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"');
  const build = steps.find((step) => step.name === "Assemble and load the release image");
  expect(build?.env?.SHA).toBe("${{ steps.meta.outputs.sha }}");
  expect(build?.run).toContain('--env "SENTRY_RELEASE=$SHA"');
  expect(build?.run).toContain('--label "org.opencontainers.image.revision=$SHA"');
  const smoke = steps.at(-2);
  const push = publish.jobs.publish.steps?.at(-1);
  expect(smoke?.env?.SHA).toBe(build?.env?.SHA);
  expect(publish.jobs.build.outputs?.sha).toBe(build?.env?.SHA);
  expect(push?.env?.SHA).toBe("${{ needs.build.outputs.sha }}");
  expect(smoke?.run).toBe('bash deploy/tests/image-smoke.sh "ghcr.io/sonosphere-fm/sonosphere:$SHA"');
  expect(push?.run).toContain('docker push "ghcr.io/sonosphere-fm/sonosphere:$SHA"');
});

test("dev refs cannot reach production publishing through either workflow", () => {
  expect(publish.on.push?.branches).toEqual(["main"]);
  const mainOnly = "github.repository == 'sonosphere-fm/sonosphere' && github.ref == 'refs/heads/main'";
  const botGuard = "(github.event_name != 'push' || github.event.head_commit.author.name != 'sonosphere-bot')";
  expect(publish.jobs.gate.if).toContain(mainOnly);
  expect(publish.jobs.gate.if).toContain(
    "inputs.ref == '' && needs.changes.outputs.run-full == 'true' && github.event.head_commit.author.name != 'sonosphere-bot'"
  );
  expect(publish.jobs.suites.needs).toBe("changes");
  expect(publish.jobs.suites.if).toBe(publish.jobs.gate.if);
  expect(publish.jobs.publish.if).toBe(
    "${{ !cancelled() && needs.build.result == 'success' && ((inputs.ref == '' && needs.gate.result == 'success' && needs.suites.result == 'success') || (inputs.ref != '' && needs.gate.result == 'skipped' && needs.suites.result == 'skipped')) }}"
  );
  expect(translate.on.push?.branches).toEqual(["main"]);
  expect(translate.jobs.translate.if).toBe(`github.ref == 'refs/heads/main' && ${botGuard}`);

  const steps = publish.jobs.build.steps ?? [];
  const verify = steps[steps.findIndex((step) => step.uses?.startsWith("actions/checkout@")) + 1];
  expect(verify?.run).toBe("git merge-base --is-ancestor HEAD refs/remotes/origin/main");
  expect(verify?.if).toBeUndefined();
});
