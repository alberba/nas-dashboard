/** Account of the demo hub; it only exists in its temporary database. */
export const account = {
  name: "Demo",
  email: "demo@hub.invalid",
  password: "Demo-only-password-not-a-secret",
};
export const demoPort = Number(process.env.DEMO_PORT ?? 3200);
export const demoOrigin = `http://localhost:${demoPort}`;
