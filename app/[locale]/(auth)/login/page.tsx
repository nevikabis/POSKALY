import { demoLoginCredentials } from "@/lib/auth/demo-login";
import {
  redirectSignedInVisitor,
  type GuestPageProps,
} from "@/lib/auth/post-login-destination";
import { LoginPageClient } from "./login-content";

export default async function LoginPage(props: GuestPageProps) {
  await redirectSignedInVisitor(props);

  return <LoginPageClient demoCredentials={demoLoginCredentials()} />;
}
