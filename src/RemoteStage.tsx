import { DesktopRemote } from "./desktop-remote";

/** One shared workspace in the main stage, over the device tunnel. Loaded lazily with Remote Web's CSS. */
export default function RemoteStage({
  hostId,
  workspaceId,
}: {
  hostId: string;
  workspaceId: string;
}) {
  return (
    <DesktopRemote
      available
      entry="stage"
      initialTarget={{ hostId, workspaceId }}
    />
  );
}
