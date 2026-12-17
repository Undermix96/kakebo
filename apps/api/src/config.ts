export interface Config {
  port: number;
  /** Directory with the built web app; null = API only. */
  staticDir: string | null;
  /** Holds kakebo.db and backup/ (the Docker volume in production). */
  dataDir: string;
  /** Drizzle migrations folder; null = the one shipped with @kakebo/db (development). */
  migrationsDir: string | null;
}

/** No authentication settings: the app does not verify Cloudflare Access (D40). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: Number(env.PORT ?? 8080),
    staticDir: env.STATIC_DIR?.trim() || null,
    dataDir: env.DATA_DIR?.trim() || './data',
    migrationsDir: env.MIGRATIONS_DIR?.trim() || null,
  };
}
