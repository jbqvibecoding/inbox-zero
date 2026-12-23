import { PageWrapper } from "@/components/PageWrapper";
import { OrganizationTabs } from "@/app/(app)/organization/[organizationId]/OrganizationTabs";
import { OrgRoutines } from "@/app/(app)/organization/[organizationId]/routines/OrgRoutines";

export default async function OrgRoutinesPage({
  params,
}: {
  params: Promise<{ organizationId: string }>;
}) {
  const { organizationId } = await params;

  return (
    <PageWrapper>
      <OrganizationTabs organizationId={organizationId} />
      <div className="mt-6">
        <OrgRoutines organizationId={organizationId} />
      </div>
    </PageWrapper>
  );
}
