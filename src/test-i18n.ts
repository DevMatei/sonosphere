import { beforeAll } from "bun:test";
import { featureLoaders, type FeatureNamespace } from "../shared/i18n/client";
import { loadNamespaces } from "./i18n";

beforeAll(async () => {
  await loadNamespaces(...(Object.keys(featureLoaders) as FeatureNamespace[]));
});
