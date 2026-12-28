/** The real tools over both plugin files: a call goes tool → connector → window → code.js and back. */
import { McpServer } from "@modelcontextprotocol/server";
import { registerAnnotationTools } from "../../src/core/annotation-tools";
import { registerSlotTools } from "../../src/core/slot-tools";
import { WebSocketConnector } from "../../src/core/websocket-connector";
import { registerWriteTools } from "../../src/core/write-tools";
import { registerFigmaAPITools } from "../../src/core/figma-tools";
import { registerDeepComponentTools } from "../../src/core/deep-component-tools";
import { loadJoined } from "./whole-window";

export async function joinedTools(figma: Record<string, unknown>) {
	const { window, plugin } = await loadJoined({ ports: [9223], figma });
	const connector = new WebSocketConnector({
		isClientConnected: () => true,
		sendCommand: async (method: string, params: Record<string, unknown>) => {
			const answer = await window.command(9223, method, params);
			if (answer.error) throw new Error(answer.error);
			return answer.result;
		},
		getActiveFileKey: () => "KA",
		getConnectedFiles: () => [{ fileKey: "KA", fileName: "Test file" }],
	} as never);
	const server = new McpServer({ name: "t", version: "0" });
	const get = async () => connector as any;
	registerSlotTools(server, get);
	registerWriteTools(server, get);
	registerFigmaAPITools(server, async () => ({}) as any, () => "https://www.figma.com/design/KA/Test", new Map(), undefined, get);
	registerDeepComponentTools(server, get);
	registerAnnotationTools(server, get);
	const tools = (server as any)._registeredTools;
	return {
		plugin,
		window,
		connector,
		call: async (name: string, args: Record<string, unknown>) => {
			// Read as a client's call is: the schema can change what the tool gets.
			const reply = await tools[name].handler(tools[name].inputSchema.parse(args));
			const image = reply.content.find((part: { type: string }) => part.type === "image");
			return { isError: reply.isError === true, ...JSON.parse(reply.content[0].text), ...(image && { imageData: image.data }) };
		},
	};
}
