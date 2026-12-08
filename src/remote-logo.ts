/** A workspace's logo as the Host's directory reports it (absent: the globe stands in). */
export type RemoteLogo =
  | { image: { sha256: string; mime: string; size: number } }
  | { github: { owner: string } };

/** The page the logo shows directly, or `undefined` for an image that must be fetched from the Host. */
export const remoteLogoUrl = (logo: RemoteLogo | null | undefined) =>
  logo && "github" in logo
    ? `https://github.com/${logo.github.owner}.png?size=64`
    : undefined;

/** The image's hash when the Host holds its bytes. */
export const remoteLogoHash = (logo: RemoteLogo | null | undefined) =>
  logo && "image" in logo ? logo.image.sha256 : undefined;

// Fetched images by sha256 for the app lifetime: a new hash is a new fetch.
const images = new Map<string, Promise<string>>();

/** The image as a data URL; a failed fetch is not remembered. */
export function remoteLogoImage(
  sha256: string,
  fetch: () => Promise<{ mime: string; data: string }>,
) {
  let value = images.get(sha256);
  if (!value) {
    value = fetch().then(
      ({ mime, data }) => `data:${mime};base64,${data}`,
      (cause) => {
        images.delete(sha256);
        throw cause;
      },
    );
    images.set(sha256, value);
  }
  return value;
}
