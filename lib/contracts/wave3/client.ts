import type * as z from "zod";
import type * as CC from "./customer-contracts";

/**
 * BT port wave 3: posmic's generated OpenAPI types (packages/contracts/client) for the screens that name them, read
 * from the same zod contracts (`z.output`). A name not listed reads as `any`.
 */
type Out<S> = S extends z.ZodType ? z.output<S> : never;

interface Named {
  CustomerContract: Out<typeof CC.CustomerContractSchema>;
  CustomerContractLine: Out<typeof CC.CustomerContractLineSchema>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type components = { schemas: Named & Record<string, any> };
