import http from "node:http";
import dotenv from "dotenv";

// supertest starts and stops a throwaway server for every request. Node 19+
// keeps client sockets alive by default, so a later request could reuse a
// socket to a server that already closed ("socket hang up", now and then).
http.globalAgent = new http.Agent({ keepAlive: false });
import path from "node:path";

dotenv.config({ path: path.resolve(__dirname, "../.env.test"), override: true });
