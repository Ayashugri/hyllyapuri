import type { Config, Context } from "@netlify/functions";
import { handleApi } from "../../server/api";

export default async (request: Request, context: Context) => handleApi(request, context.ip ?? "unknown");

export const config: Config = {
  path: "/api/*",
};
