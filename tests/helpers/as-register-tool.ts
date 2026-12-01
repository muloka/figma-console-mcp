/**
 * Mock servers in these tests capture each registration as
 * (name, description, shape, handler) — the argument order of SDK v1's legacy
 * server.tool(). Source code registers through
 * server.registerTool(name, { description, inputSchema: z.object(shape) }, handler);
 * this adapter turns that call back into the capture the tests already read,
 * unwrapping inputSchema to its raw shape so `schema.fileKey` and friends keep
 * working.
 */
export function asRegisterTool<R>(
	capture: (name: string, description: string, schema: any, handler: any) => R,
): (name: string, config: { description?: string; inputSchema?: any }, handler: any) => R {
	return (name, config, handler) =>
		capture(name, config?.description ?? "", config?.inputSchema?.shape ?? config?.inputSchema, handler);
}
