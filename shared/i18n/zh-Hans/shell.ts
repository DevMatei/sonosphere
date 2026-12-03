import { shellCatalog } from "../shell-catalog" with { type: "macro" };
import common from "./common";

export default { common, ...(await shellCatalog("zh-Hans")) };
