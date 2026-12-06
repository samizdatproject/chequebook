import { repoUrl } from "@/lib/env";

export function Footer() {
  return (
    <footer className="footer">
      <div className="shell">
        <span>Chequebook · a QDay Aevum testnet demo. Test money only. Not affiliated with QDay.</span>
        <a href={repoUrl} target="_blank" rel="noreferrer">
          Source code
        </a>
      </div>
    </footer>
  );
}
