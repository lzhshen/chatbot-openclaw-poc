export interface ParsedSseMessage {
  event: string;
  data: string;
}

export interface SseParser {
  push(chunk: string): void;
  flush(): void;
}

function parseBlock(block: string): ParsedSseMessage | null {
  const trimmed = block.trim();
  if (!trimmed) {
    return null;
  }

  const lines = trimmed.split(/\r?\n/);
  let event = "message";
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith("event:")) {
      event = line.slice("event:".length).trim() || "message";
      continue;
    }

    if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).trimStart());
    }
  }

  if (dataLines.length === 0) {
    return null;
  }

  return {
    event,
    data: dataLines.join("\n"),
  };
}

export function createSseParser(onMessage: (message: ParsedSseMessage) => void): SseParser {
  let buffer = "";

  function emitCompleteBlocks() {
    while (true) {
      const boundaryIndex = buffer.indexOf("\n\n");
      if (boundaryIndex === -1) {
        break;
      }

      const block = buffer.slice(0, boundaryIndex);
      buffer = buffer.slice(boundaryIndex + 2);
      const message = parseBlock(block);
      if (message) {
        onMessage(message);
      }
    }
  }

  return {
    push(chunk: string) {
      buffer += chunk.replace(/\r\n/g, "\n");
      emitCompleteBlocks();
    },
    flush() {
      const message = parseBlock(buffer);
      if (message) {
        onMessage(message);
      }
      buffer = "";
    },
  };
}

export async function readSseStream(
  stream: ReadableStream<Uint8Array>,
  onMessage: (message: ParsedSseMessage) => void,
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser(onMessage);

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        parser.push(decoder.decode(value, { stream: true }));
      }
    }

    parser.push(decoder.decode());
    parser.flush();
  } finally {
    reader.releaseLock();
  }
}
