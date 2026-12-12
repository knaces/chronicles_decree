// One notifications container for the app. No `zIndex` prop: Mantine's 400
// default is the documented overlay order (ui-foundation.md F-05/6.7).
import { Notifications } from "@mantine/notifications";

export function AppNotifications() {
  return <Notifications position="bottom-right" limit={3} autoClose={4000} />;
}
