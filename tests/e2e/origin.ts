/** Address of the server under test; `E2E_PORT` moves it away from 3000. */
export const port = Number(process.env.E2E_PORT ?? 3000);
export const origin = `http://localhost:${port}`;
