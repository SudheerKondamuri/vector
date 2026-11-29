#!/usr/bin/env node
import { setupPaths, readSetupManifest, ownedContainer, runCommand } from "./setup-local.mjs";

try {
  const paths = setupPaths();
  if (paths.help) console.log("Usage: node scripts/stop-local.mjs [--directory PATH]\nStops only containers recorded and labeled by setup-local. PostgreSQL and chain volumes, environment, operator credentials and all application data are retained. Use setup-local.mjs --restart to resume.");
  else {
    if (paths.restart || paths.email) throw new Error("Use setup-local.mjs for --restart or --email");
    const manifest = await readSetupManifest(paths.manifestFile);
    // Validate every identity before stopping any service.
    const containers = [];
    for (const role of ["mailpit", "anvil", "postgres"]) if (manifest.containers[role]) containers.push(await ownedContainer(manifest, role));
    for (const container of containers) if (container.State.Running) await runCommand("docker", ["stop", "--time", "20", container.Id], "Stop owned local service", {}, 30000);
    console.log(`Stopped this Vector setup's services. All data retained.\nSetup manifest: ${paths.manifestFile}`);
  }
} catch (error) { process.stderr.write(`${error instanceof Error ? error.message : "Stopping local services failed"}\n`); process.exitCode = 1; }
