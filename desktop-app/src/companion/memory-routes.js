// Which files under the companion's virtual data root are companion memory, and how each one reaches
// the server. The rules are part of the shared contract (protocol), so the companion and the
// server's memory store agree on them. Owner decision 2026-10-19 ("서버에 ㄱㄱ"): every memory
// file is stored on the server and the PC keeps it in RAM only.
export { MEMORY_ROUTES as ROUTES, createMemoryRoutes } from '@companion/protocol';
