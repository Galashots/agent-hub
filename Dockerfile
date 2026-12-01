FROM node:22-alpine

LABEL io.modelcontextprotocol.server.name="io.github.ichikuruma22-star/agent-hub"
LABEL org.opencontainers.image.source="https://github.com/ichikuruma22-star/agent-hub"
LABEL org.opencontainers.image.description="Local MCP room connecting 34 AI apps & 28 frontier, Chinese & local models. Zero dependencies."
LABEL org.opencontainers.image.licenses="MIT"

WORKDIR /app

COPY package.json cli.mjs mcp-stdio.mjs ./
COPY src ./src

ENV NODE_ENV=production \
    AGENT_HUB_DATA_DIR=/data

RUN mkdir -p /data && chown -R node:node /app /data

USER node

EXPOSE 18790

ENTRYPOINT ["node", "--no-warnings"]
CMD ["mcp-stdio.mjs"]
