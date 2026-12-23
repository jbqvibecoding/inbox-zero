import useSWR from "swr";
import type { OrganizationRoutinesResponse } from "@/app/api/organizations/[organizationId]/routines/route";

export function useOrganizationRoutines(organizationId: string) {
  return useSWR<OrganizationRoutinesResponse>(
    `/api/organizations/${organizationId}/routines`,
  );
}
