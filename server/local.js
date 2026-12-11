const { createServer } = require("node:http");
const { readFile } = require("node:fs/promises");
const { join } = require("node:path");
const newsHandler = require("../api/news");

const host = "127.0.0.1";
const root = join(__dirname, "..");
const publicFiles = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/style.css", ["style.css", "text/css; charset=utf-8"]],
  ["/script.js", ["script.js", "text/javascript; charset=utf-8"]],
]);

function send(response, status, type, body) {
  response.writeHead(status, { "Content-Type": type, "Content-Length": Buffer.byteLength(body) });
  response.end(body);
}

function createLocalServer({ handleNews = newsHandler } = {}) {
  return createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
      "img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");

    const port = request.socket.localPort;
    const hostSuffix = port === 80 ? "" : ":" + port;
    if (![host + hostSuffix, "localhost" + hostSuffix, host + ":" + port, "localhost:" + port]
      .includes(request.headers.host)) {
      return send(response, 421, "text/plain; charset=utf-8", "Use the loopback address.\n");
    }

    // Match the raw path. Normalizing or decoding it could turn an unknown path into a public one.
    const path = request.url.split("?", 1)[0];

    try {
      if (path === "/api/news") {
        const methods = {
          setHeader: (name, value) => response.setHeader(name, value),
          status(code) { response.statusCode = code; return methods; },
          json(body) {
            send(response, response.statusCode, "application/json; charset=utf-8", JSON.stringify(body));
          },
        };
        return await handleNews(request, methods);
      }

      const asset = publicFiles.get(path);
      if (!asset) return send(response, 404, "text/plain; charset=utf-8", "Not found.\n");
      if (request.method !== "GET" && request.method !== "HEAD") {
        response.setHeader("Allow", "GET, HEAD");
        return send(response, 405, "text/plain; charset=utf-8", "Use GET or HEAD.\n");
      }

      const [file, type] = asset;
      return send(response, 200, type, await readFile(join(root, file)));
    } catch {
      if (response.headersSent) return response.destroy();
      return send(response, 500, "text/plain; charset=utf-8", "Unable to serve the briefing.\n");
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("PORT must be an integer from 1 to 65535.");
    process.exitCode = 1;
  } else {
    const server = createLocalServer();
    server.on("error", (error) => {
      console.error("Could not start the briefing: " + error.message);
      process.exitCode = 1;
    });
    server.listen(port, host, () => console.log("AI News Briefing: http://" + host + ":" + port + "/"));
    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.once(signal, () => server.close());
    }
  }
}

module.exports = { createLocalServer, host };
