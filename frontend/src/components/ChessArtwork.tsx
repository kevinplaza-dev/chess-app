import knightImage from "../assets/chess-knight.webp";

export function ChessArtwork({ compact = false }: { compact?: boolean }) {
  return <figure className={`chess-artwork${compact ? " chess-artwork-compact" : ""}`} aria-hidden="true">
    <img src={knightImage} alt="" width={1086} height={1448}
      // Phones hide the sign-in artwork, so only the home page fetches it up front.
      loading={compact ? "eager" : "lazy"} fetchPriority={compact ? "high" : "auto"} decoding="async" />
  </figure>;
}
