import { redirectToEmailAccountPath } from "@/utils/account";

export default async function AboutYouRedirectPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await redirectToEmailAccountPath("/about-you", await searchParams);
}
