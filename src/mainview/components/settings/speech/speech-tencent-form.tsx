import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Controller, FormProvider, useForm } from "react-hook-form";
import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { TENCENT_ASR_ENGINE, TENCENT_TTS_VOICE } from "../../../../shared/speech";
import { SpeechCommonFields } from "./speech-common-fields";
import { OptionalLabel, SpeechSection } from "./speech-form-section";
import {
  speechTencentDefaultValues,
  speechTencentFromProvider,
  speechTencentSchema,
  speechTencentToDraft,
  type SpeechProviderFormProps,
  type SpeechTencentFormValues,
} from "./speech-form";

/**
 * Tencent（腾讯云）表单：左列 = 名称/服务商 + 共享凭据（APPID / SecretId / SecretKey），
 * 右列 = 识别（引擎）/ 合成（音色）。
 */
export function SpeechTencentForm({
  open,
  initial,
  seededName,
  onSave,
  onProviderChange,
}: SpeechProviderFormProps) {
  const { t } = useTranslation();
  const form = useForm<SpeechTencentFormValues>({
    resolver: standardSchemaResolver(speechTencentSchema),
    mode: "onTouched",
    defaultValues: speechTencentDefaultValues(),
  });

  useEffect(() => {
    if (!open) return;
    form.reset({ ...speechTencentFromProvider(initial), name: seededName });
  }, [open, initial, seededName, form]);

  const renderError = (message?: string) =>
    message ? <FieldError errors={[{ message: t(message, message) }]} /> : null;

  return (
    <FormProvider {...form}>
      <form
        id="form-speech"
        onSubmit={form.handleSubmit((values) => onSave(speechTencentToDraft(values)))}
        className="grid grid-cols-1 gap-4 py-2 md:grid-cols-2 md:gap-5"
      >
        {/* 左：名称 / 服务商 / 共享凭据 */}
        <FieldGroup>
          <SpeechCommonFields onProviderChange={onProviderChange} />
          <Controller
            name="appId"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid}>
                <FieldLabel
                  htmlFor="speech-tx-appid"
                  className="text-[0.6875rem] text-muted-foreground"
                >
                  {t("settings.speech.form.appId", "App ID")}
                </FieldLabel>
                <Input
                  {...field}
                  id="speech-tx-appid"
                  aria-invalid={fieldState.invalid}
                  className="h-8 text-[0.6875rem]! font-mono text-foreground/70 focus-visible:ring-0.5"
                />
                {renderError(fieldState.error?.message)}
              </Field>
            )}
          />
          <Controller
            name="apiKey"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid}>
                <FieldLabel
                  htmlFor="speech-tx-apikey"
                  className="text-[0.6875rem] text-muted-foreground"
                >
                  {t("settings.speech.form.secretId", "SecretId")}
                </FieldLabel>
                <Input
                  {...field}
                  id="speech-tx-apikey"
                  aria-invalid={fieldState.invalid}
                  className="h-8 text-[0.6875rem]! font-mono text-foreground/70 focus-visible:ring-0.5"
                />
                {renderError(fieldState.error?.message)}
              </Field>
            )}
          />
          <Controller
            name="apiSecret"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid}>
                <FieldLabel
                  htmlFor="speech-tx-api-secret"
                  className="text-[0.6875rem] text-muted-foreground"
                >
                  {t("settings.speech.form.secretKey", "SecretKey")}
                </FieldLabel>
                <Input
                  {...field}
                  id="speech-tx-api-secret"
                  type="password"
                  aria-invalid={fieldState.invalid}
                  className="h-8 text-[0.6875rem]! font-mono text-foreground/70 focus-visible:ring-0.5"
                />
                {renderError(fieldState.error?.message)}
              </Field>
            )}
          />
          <Controller
            name="baseUrl"
            control={form.control}
            render={({ field }) => (
              <Field>
                <OptionalLabel htmlFor="speech-tx-baseurl">Endpoint</OptionalLabel>
                <Input
                  {...field}
                  id="speech-tx-baseurl"
                  placeholder="wss://..."
                  className="h-8 text-[0.6875rem]! font-mono text-foreground/70 focus-visible:ring-0.5"
                />
              </Field>
            )}
          />
          <Controller
            name="language"
            control={form.control}
            render={({ field }) => (
              <Field>
                <OptionalLabel htmlFor="speech-tx-language">
                  {t("settings.speech.form.language", "Language")}
                </OptionalLabel>
                <Input
                  {...field}
                  id="speech-tx-language"
                  className="h-8 text-[0.6875rem]! text-foreground/70 focus-visible:ring-0.5"
                />
              </Field>
            )}
          />
        </FieldGroup>

        {/* 右：识别 / 合成 */}
        <FieldGroup className="mt-3">
          <SpeechSection
            title={t("settings.speech.form.recognition", "Recognition")}
            description={t(
              "settings.speech.form.recognitionDesc",
              "Realtime speech-to-text for chat voice input.",
            )}
          >
            <Controller
              name="asrModel"
              control={form.control}
              render={({ field: engineField }) => (
                <Field>
                  <OptionalLabel htmlFor="speech-tx-engine">Engine</OptionalLabel>
                  <Input
                    {...engineField}
                    id="speech-tx-engine"
                    placeholder={TENCENT_ASR_ENGINE}
                    className="h-8 text-[0.6875rem]! font-mono text-foreground/70 focus-visible:ring-0.5"
                  />
                </Field>
              )}
            />
          </SpeechSection>

          <SpeechSection
            title={t("settings.speech.form.synthesis", "Synthesis")}
            description={t(
              "settings.speech.form.synthesisDesc",
              "Read agent replies out loud with this voice.",
            )}
          >
            <Controller
              name="voice"
              control={form.control}
              render={({ field: voiceField }) => (
                <Field>
                  <OptionalLabel htmlFor="speech-tx-voice">
                    {t("settings.speech.form.voice", "Voice")}
                  </OptionalLabel>
                  <Input
                    {...voiceField}
                    id="speech-tx-voice"
                    placeholder={TENCENT_TTS_VOICE}
                    className="h-8 text-[0.6875rem]! font-mono text-foreground/70 focus-visible:ring-0.5"
                  />
                </Field>
              )}
            />
          </SpeechSection>
        </FieldGroup>
      </form>
    </FormProvider>
  );
}
