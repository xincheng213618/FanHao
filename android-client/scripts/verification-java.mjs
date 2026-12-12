import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

// Android's Windows JDK installer includes the patch version in the directory.
// Only supply a default to verification children, never to builds or the host.
export function verificationJavaEnvironment(env = process.env, platform = process.platform) {
  if (platform !== "win32" || env.JAVA_HOME?.trim()) return env;
  const root = path.join(env.ProgramFiles || "C:\\Program Files", "Android", "openjdk");
  let candidates;
  try {
    candidates = readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^jdk-21(?:\.\d+)*$/i.test(entry.name))
      .map(entry => entry.name)
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  } catch {
    return env;
  }
  for (const name of candidates) {
    const home = path.join(root, name);
    try {
      if (!["java.exe", "javac.exe"].every(tool => statSync(path.join(home, "bin", tool)).isFile())) continue;
      if (!/^JAVA_VERSION="21(?:[.+-][^"]*)?"$/m.test(readFileSync(path.join(home, "release"), "utf8"))) continue;
      return { ...env, JAVA_HOME: home };
    } catch {
      // A partly installed or unreadable JDK should not mask a usable one.
    }
  }
  return env;
}
