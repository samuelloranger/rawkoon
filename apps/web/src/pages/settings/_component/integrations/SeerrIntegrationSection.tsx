import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { normalizeUrl } from "@rawkoon/shared/utils/integrationUrl";
import { apiErrorMessage } from "@/lib/api/httpClient";
import { INTEGRATION_ENDPOINTS } from "@/lib/endpoints";
import { useSeerrIntegration } from "@/pages/settings/useSeerrIntegration";
import { useUpdateSeerrIntegration } from "@/pages/settings/useUpdateSeerrIntegration";
import { IntegrationSectionCard } from "@/pages/settings/_component/integrations/IntegrationSectionCard";
import { IntegrationTestButton } from "@/pages/settings/_component/integrations/IntegrationTestButton";
import { IntegrationUrlInput } from "@/pages/settings/_component/integrations/IntegrationUrlInput";

export function SeerrIntegrationSection() {
  const { data, isLoading } = useSeerrIntegration();
  return (
    <SeerrIntegrationSectionImpl
      key={data?.integration?.type ?? "pending"}
      data={data}
      isLoading={isLoading}
    />
  );
}

function SeerrIntegrationSectionImpl({
  data,
  isLoading,
}: {
  data: ReturnType<typeof useSeerrIntegration>["data"];
  isLoading: boolean;
}) {
  const { t } = useTranslation("common");
  const saveMutation = useUpdateSeerrIntegration();
  const [websiteUrl, setWebsiteUrl] = useState(
    data?.integration?.website_url || "",
  );
  const [apiKey, setApiKey] = useState("");
  const [enabled, setEnabled] = useState(Boolean(data?.integration?.enabled));
  const keyIsSet = Boolean(data?.integration?.api_key_set);

  const isDirty = useMemo(() => {
    if (!data?.integration) return false;
    return (
      normalizeUrl(websiteUrl) !==
        normalizeUrl(data.integration.website_url ?? "") ||
      apiKey !== "" ||
      enabled !== Boolean(data.integration.enabled)
    );
  }, [data, websiteUrl, apiKey, enabled]);

  const handleCancel = () => {
    setWebsiteUrl(data?.integration?.website_url || "");
    setApiKey("");
    setEnabled(Boolean(data?.integration?.enabled));
  };

  const handleSave = () => {
    saveMutation
      .mutateAsync({ website_url: websiteUrl, api_key: apiKey, enabled })
      .then(() => {
        setApiKey("");
        toast.success(t("settings.integrations.saveSuccess"));
      })
      .catch((error) =>
        toast.error(
          apiErrorMessage(error, t("settings.integrations.saveError")),
        ),
      );
  };

  return (
    <IntegrationSectionCard
      title="Seerr"
      description={t("settings.integrations.seerr.help")}
      enabled={enabled}
      onEnabledChange={setEnabled}
      onCancel={handleCancel}
      onSave={handleSave}
      loading={isLoading}
      saving={saveMutation.isPending}
      isDirty={isDirty}
    >
      <IntegrationUrlInput
        label={t("settings.integrations.seerr.websiteUrl")}
        value={websiteUrl}
        onChange={setWebsiteUrl}
        placeholder="https://seerr.example.com"
      />
      <div>
        <label
          htmlFor="seerr-integration-section-api-key"
          className="block text-sm font-medium text-neutral-300 mb-2"
        >
          {t("settings.integrations.seerr.apiKey")}
        </label>
        <input
          id="seerr-integration-section-api-key"
          type="password"
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder={
            keyIsSet
              ? t("settings.integrations.seerr.apiKeySetPlaceholder")
              : t("settings.integrations.seerr.apiKeyPlaceholder")
          }
          className="focus-ring w-full px-4 py-2 border border-neutral-600 rounded-lg bg-neutral-900 text-white font-mono"
        />
        {!apiKey.trim() && !keyIsSet && (
          <p className="mt-1 text-xs text-neutral-500">
            {t("settings.integrations.seerr.apiKeyPlaceholder")}
          </p>
        )}
        {!apiKey.trim() && keyIsSet && (
          <p className="mt-1 text-xs text-neutral-500">
            {t("settings.integrations.apiKeyBlankHint")}
          </p>
        )}
      </div>
      <IntegrationTestButton
        endpoint={INTEGRATION_ENDPOINTS.SEERR_TEST}
        website_url={websiteUrl}
        api_key={apiKey}
      />
    </IntegrationSectionCard>
  );
}
