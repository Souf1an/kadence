// Pure demo rules shared by the invitation flows (step 17a). Not "use server".
// The demo accounts' credentials are public: they must never become members of anything but the
// demo restaurant, and a demo restaurant never invites anyone.
import { isDemoEmail } from "@/lib/demo-config";

export function invitationRefusal(input: { invitationEmail: string; restaurantIsDemo: boolean; userEmail?: string | null }): "DEMO_RESTRICTED" | null {
  if (input.restaurantIsDemo) return "DEMO_RESTRICTED";
  if (isDemoEmail(input.invitationEmail)) return "DEMO_RESTRICTED";
  if (input.userEmail !== undefined && isDemoEmail(input.userEmail)) return "DEMO_RESTRICTED";
  return null;
}
