import { lazy, Suspense, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Button, Input } from "../../kit";
import { Markdown, MdEditor } from "../../md";
import { ProfileLinksEditor } from "../../ui/profile-links-editor";
import { ProfileStyleSettings } from "../../ui/profile-style-settings";
import { Art, Section, useAction } from "../../ui/base";
import { ImageWithFallback } from "../../ui/image";
import { ImageCropper } from "../../ui/image-cropper";
import { YourInvites } from "../invites";
import type { InviteMine } from "../../../shared/invites";
import { api, imageUrl, invalidateAll, invalidateProfile, mergeProfile, useApi, useAuth, type Ok } from "../../lib";
import { contributionLimit } from "../../../shared/access";
import type { ProfileSaved } from "../../../shared/account";
import type { ImageSaved } from "../../../shared/images";
import { t } from "../../i18n";

// The country picker carries every flag, so it loads separately.
const CountryInput = lazy(() => import("../../ui/country").then((m) => ({ default: m.CountryInput })));

export function InviteSettings() {
  const q = useApi<InviteMine>("/invites/mine");
  if (!q.data) return null;
  return (
    <Section title={t("user.invitesTitle")} more="/invites" moreLabel={t("user.topInviters")}>
      <YourInvites link={q.data.link} invited={q.data.invited} />
    </Section>
  );
}

export function ProfileSettings() {
  const { me, setMe, refresh } = useAuth();
  const maxMb = contributionLimit(me ?? {}, "imageUploadMb");
  const act = useAction();
  const img = useAction();
  const [crop, setCrop] = useState<File | null>(null);
  const [previewAbout, setPreviewAbout] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const [f, setF] = useState({
    realname: me!.realname,
    pronouns: me!.pronouns,
    country: me!.country,
    about: me!.about,
    links: me!.links ?? [],
    usernameFont: me!.usernameFont ?? "default",
    profileAccent: me!.profileAccent ?? null,
    profileAccentEnd: me!.profileAccentEnd ?? null,
  });
  const set = (k: "realname" | "pronouns") => (e: ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const upload = (e: ChangeEvent<HTMLInputElement>) => {
    const x = e.target.files?.[0];
    if (x) setCrop(x);
    e.target.value = "";
  };

  const removeImage = () =>
    img.run(async () => {
      await api<Ok>("/image", { method: "DELETE" });
      refresh();
    });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    act.run(async () => {
      const r = await api<ProfileSaved>("/me", { method: "PATCH", body: f });
      setMe(mergeProfile(me, r.user));
      if (me) invalidateProfile(me.username);
      return t("settings.profileSaved");
    });
  };

  return (
    <>
      {crop && (
        <ImageCropper
          file={crop}
          maxMb={maxMb}
          kind="avatar"
          onClose={() => setCrop(null)}
          onSave={async (image) => {
            await api<ImageSaved>("/image?type=user", { raw: image, headers: { "Content-Type": image.type } });
            refresh();
            invalidateAll();
          }}
        />
      )}
      <Section title={t("settings.avatar")}>
        <div className="avatar-edit">
          <button
            type="button"
            className="avatar avatar-pick"
            aria-label={t("settings.changeAvatar")}
            onClick={() => file.current?.click()}
            disabled={img.busy}
          >
            <Art image={me!.image} kind="user" />
          </button>
          <Input ref={file} type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif" onChange={upload} />
          <div className="avatar-side">
            <div className="avatar-actions">
              <Button kind="btn small" loading={img.busy} onClick={() => file.current?.click()}>
                {me!.image ? t("settings.changePicture") : t("settings.uploadPicture")}
              </Button>
              {me!.image && (
                <button type="button" className="linklike muted" onClick={removeImage}>
                  {t("settings.remove")}
                </button>
              )}
            </div>
            <p className="muted small">{t("settings.avatarFormatsWithUploadLimit", { max: maxMb })}</p>
            {img.note}
          </div>
        </div>
      </Section>
      <BannerSettings />
      <Section title={t("settings.profile")}>
        <form className="form" onSubmit={submit}>
          <ProfileStyleSettings value={f} onChange={(style) => setF((f) => ({ ...f, ...style }))} disabled={act.busy} />
          <label>
            {t("settings.displayName")}
            <Input value={f.realname} onChange={set("realname")} maxLength={60} />
          </label>
          <label>
            {t("settings.pronouns")}
            <Input
              value={f.pronouns}
              onChange={set("pronouns")}
              placeholder={t("settings.pronounsPlaceholder")}
              maxLength={30}
            />
          </label>
          <label>
            {t("settings.country")}
            <Suspense fallback={<Input value={f.country} disabled />}>
              <CountryInput value={f.country} onChange={(v) => setF((p) => ({ ...p, country: v }))} />
            </Suspense>
          </label>
          <div className="field-block">
            <div className="flex items-center justify-between gap-3 mb-2">
              <span className="field-label">{t("settings.aboutMe")}</span>
              <Button
                type="button"
                kind="btn ghost small"
                aria-pressed={previewAbout}
                onClick={() => setPreviewAbout(!previewAbout)}
              >
                {previewAbout ? t("settings.write") : t("settings.preview")}
              </Button>
            </div>
            {previewAbout ? (
              <div className="border border-site-line p-3 min-h-[140px] [overflow-wrap:anywhere]">
                <Markdown text={f.about} images typography />
              </div>
            ) : (
              <MdEditor
                label={t("settings.aboutMe")}
                rows={5}
                value={f.about}
                onChange={(about) => setF((f) => ({ ...f, about }))}
                maxLength={2000}
                images
                imageUpload="about"
              />
            )}
            <p className="muted small">{t("settings.aboutHintWithUploadLimit", { max: maxMb })}</p>
            <p className="muted small">{t("settings.aboutTypographyHint")}</p>
          </div>
          <ProfileLinksEditor links={f.links} onChange={(links) => setF({ ...f, links })} />
          {act.note}
          <Button kind="btn" loading={act.busy}>
            {t("settings.saveProfile")}
          </Button>
        </form>
      </Section>
    </>
  );
}

function BannerSettings() {
  const { me, refresh } = useAuth();
  const maxMb = contributionLimit(me ?? {}, "imageUploadMb");
  const act = useAction();
  const file = useRef<HTMLInputElement>(null);
  const [crop, setCrop] = useState<File | null>(null);

  const upload = (e: ChangeEvent<HTMLInputElement>) => {
    const image = e.target.files?.[0];
    e.target.value = "";
    if (image) setCrop(image);
  };

  const remove = () =>
    act.run(async () => {
      await api<Ok>("/image?type=banner", { method: "DELETE" });
      refresh();
      invalidateAll();
      return t("settings.bannerRemoved");
    });

  return (
    <Section title={t("settings.banner")}>
      {crop && (
        <ImageCropper
          file={crop}
          maxMb={maxMb}
          kind="banner"
          onClose={() => setCrop(null)}
          onSave={async (image) => {
            await api<ImageSaved>("/image?type=banner", { raw: image, headers: { "Content-Type": image.type } });
            refresh();
            invalidateAll();
          }}
        />
      )}
      <div className="banner-edit">
        {me!.banner && (
          <ImageWithFallback
            className="banner-preview"
            src={imageUrl(me!.banner)}
            alt={t("settings.bannerAlt")}
            fallback={<span className="image-placeholder">{t("settings.bannerLoading")}</span>}
            errorFallback={<span className="image-placeholder">{t("settings.imageUnavailable")}</span>}
          />
        )}
        <Input
          ref={file}
          type="file"
          hidden
          accept="image/png,image/jpeg,image/webp,image/gif"
          onChange={upload}
          disabled={act.busy}
        />
        <div className="avatar-actions">
          <Button kind="btn small" type="button" loading={act.busy} onClick={() => file.current?.click()}>
            {me!.banner ? t("settings.changeBanner") : t("settings.uploadBanner")}
          </Button>
          {me!.banner && (
            <button type="button" className="linklike muted" disabled={act.busy} onClick={remove}>
              {t("settings.removeBanner")}
            </button>
          )}
        </div>
        <p className="muted small">{t("settings.bannerHintWithUploadLimit", { max: maxMb })}</p>
        {act.note}
      </div>
    </Section>
  );
}
