import dotenv from "dotenv";
import { createClient } from "redis";

dotenv.config();

const client = createClient({
  username: "default",
  password: process.env.REDIS_PASSWORD,
  socket: {
    host: process.env.REDIS_HOST,
    port: Number(process.env.REDIS_PORT),
    tls: false,
  },
});

client.on("error", console.error);

await client.connect();

const callId = "0b3eee05-3f98-4655-a94f-e7d648a9ab24";

const keys = [
  `voice:call:${callId}`,
  "voice:user:6a8247d6aa5a584c3ff1d605",
  "voice:user:6aef5d884e4b33fc7c09ed9e",
];

try {
  const call = await client.get(keys[0]);

  if (call) {
    const parsed = JSON.parse(call);

    if (
      parsed.callId !== callId ||
      parsed.status !== "active"
    ) {
      throw new Error("Call state does not match expected stale call.");
    }

    const reservations = await Promise.all([
      client.get(keys[1]),
      client.get(keys[2]),
    ]);

    if (reservations.some((id) => id !== callId)) {
      throw new Error("A user reservation belongs to another call. Aborting.");
    }

    const deleted = await client.del(keys);

    console.log(`Deleted ${deleted} Redis keys.`);
  } else {
    console.log("Call record no longer exists. Nothing to clean.");
  }
} finally {
  await client.quit();
}