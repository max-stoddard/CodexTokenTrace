import { ConfigStore } from "./config-store.js";
import { createDatabase } from "./db.js";
import { Indexer } from "./indexer.js";
import { createApp } from "./app.js";

const PORT = Number.parseInt(process.env.PORT ?? "4100", 10);

async function main(): Promise<void> {
  const configStore = new ConfigStore();
  const db = createDatabase(configStore);
  const indexer = new Indexer(db, configStore);
  await indexer.initialize();

  const app = createApp(indexer, configStore);
  await app.listen({ host: "127.0.0.1", port: PORT });

  const shutdown = async () => {
    await app.close();
    await indexer.close();
    db.close();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error);
  process.exit(1);
});
