import type en from "../en/catalog-admin";
import type { Catalog } from "#locale-types";

import admin from "./admin";

export default { admin } satisfies Catalog<typeof en>;
