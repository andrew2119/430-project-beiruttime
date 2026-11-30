"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError } from "@/lib/api/client";
import { useSearchParams } from "next/navigation";
import { useSession } from "@/features/identity/session";
import {
  Input,
  Skeleton,
  BidiReference,
  Checkbox,
  Textarea,
} from "@beirut-time/ui";
import { Button, ButtonLink, Card, formatDateTime, formatMoney, Segmented } from "@beirut-time/ui/foundation";
import { ArrowDown, ArrowRight, ArrowUp, ClipboardList, Images, Save, Send, ShieldCheck, Watch } from "lucide-react";
import { PageHeader, PageLayout } from "@/shell/page-header";
import { Select } from '@beirut-time/ui';
import { normalizeDigits } from "@beirut-time/i18n";
import { useLocale } from "@/shell/locale-context";
import { BackControl } from "@/shell/foundation/back";
import { useAccessContext } from "@/shell/access-context";
import type {
  Listing,
  WatchFacts,
  Modification,
  FeeQuote,
} from "@contracts/contracts-catalog/listings/v1";
import { listingApiFor, scopedHref } from "./api";
import { copy } from "./copy";
import { Failure, OwnerPhoto, Status } from "./components";
import { parseMinor } from "./money";
import { CurrentFacts } from "./current-facts";
import { RetainedUpload } from "./upload";
import { SellerGate } from "./guest";

export default function Editor({ id }: { id: string }) {
  const access = useAccessContext(),
    organization = useSearchParams().get("organization_id");
  return (
    <SellerGate next={`/seller/listings/${id}`} organization={organization}>
      <DraftLoader
        key={`${access.fingerprint}:${organization}:${id}`}
        id={id}
        fingerprint={access.fingerprint}
        organization={organization}
      />
    </SellerGate>
  );
}
function DraftLoader({
  id,
  fingerprint,
  organization,
}: {
  id: string;
  fingerprint: string | null;
  organization: string | null;
}) {
  const locale = useLocale(),
    t = copy(locale);
  const listingApi = useMemo(
    () => listingApiFor(fingerprint, organization),
    [fingerprint, organization],
  );
  const query = useQuery({
    queryKey: ["listing-editor", fingerprint, organization, id],
    queryFn: () => listingApi.read(id),
    retry: false,
    staleTime: Infinity,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  if (query.isPending) return <PageLayout className="le-page"><PageHeader title={t.newListing}/><Skeleton label={t.loading}/></PageLayout>;
  if (!query.data)
    return (
      <PageLayout className="le-page">
        <PageHeader title={t.newListing} />
        <Failure
          error={query.error}
          t={t}
          locale={locale}
          retry={() => void query.refetch()}
        />
      </PageLayout>
    );
  return (
    <DraftEditor
      key={query.dataUpdatedAt}
      initial={query.data}
      fingerprint={fingerprint}
      organization={organization}
      reload={() => void query.refetch()}
    />
  );
}
function DraftEditor({
  initial,
  fingerprint,
  organization,
  reload,
}: {
  initial: Listing;
  fingerprint: string | null;
  organization: string | null;
  reload: () => void;
}) {
  const id = initial.id,
    locale = useLocale(),
    t = copy(locale);
  const session = useSession();
  const listingApi = useMemo(
    () => listingApiFor(fingerprint, organization),
    [fingerprint, organization],
  );
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [row, setRow] = useState(initial),
    [facts, setFacts] = useState(initial.facts);
  const [step, setStep] = useState(0),
    [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null),
    [notice, setNotice] = useState(""),
    [safe, setSafe] = useState(false);
  const [price, setPrice] = useState(
      initial.facts.price_minor === null
        ? ""
        : String(initial.facts.price_minor / 100),
    ),
    [quote, setQuote] = useState<FeeQuote | null>(()=>{
      const retained=initial.fee_snapshot as FeeQuote|null;
      return retained?.price_minor===initial.facts.price_minor?retained:null;
    });
  const [saveNeedsReview, setSaveNeedsReview] = useState(false);
  const [reviewedVersion, setReviewedVersion] = useState<Listing | null>(null);
  const [editReason,setEditReason]=useState('');
  const [editUncertain,setEditUncertain]=useState(false);
  const editHistory=useQuery({queryKey:['listing-revisions',fingerprint,organization,id,row.revision],queryFn:()=>listingApi.history(id),enabled:row.status==='published',retry:false});
  const publicationKey = useRef(crypto.randomUUID());
  const pendingPublication = useRef<{listing: Listing; quote: FeeQuote; key: string} | null>(null);
  const [publicationUncertain, setPublicationUncertain] = useState(false);
  const pendingSave = useRef<{ signature: string; key: string } | null>(null);
  const [retainedFile, setRetainedFile] = useState<{file: File; kind: "public_photo" | "private_document"} | null>(null);
  const pendingUpload = useRef(new RetainedUpload());
  const photoInput = useRef<HTMLInputElement>(null);
  const documentInput = useRef<HTMLInputElement>(null);
  const [uploadUncertain, setUploadUncertain] = useState(false);
  const [uploadNeedsReview, setUploadNeedsReview] = useState(false);
  const media = useQuery({
    queryKey: ["listing-media", fingerprint, organization, id, row.revision],
    queryFn: () => listingApi.media(id),
    retry: false,
  });
  const current = row,
    form = facts,
    editable = current.status === "draft" && !publicationUncertain,
    factsEditable = (editable || current.status === 'published') && !publicationUncertain && !editUncertain && !uploadUncertain && !uploadNeedsReview && !editHistory.data?.pending_operation_id;
  function field<K extends keyof WatchFacts>(name: K, value: WatchFacts[K]) {
    setFacts({ ...form, [name]: value });
    setDirty(true);
    setNotice("");
    setQuote(null);
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice("");
    try {
      await action();
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  }
  async function persist() {
    if (saveNeedsReview) return Promise.reject(new ApiError(409, "stale_revision", ""));
    const signature = JSON.stringify([current.revision, form, current.status==='published'?editReason:null]);
    if (pendingSave.current?.signature !== signature)
      pendingSave.current = { signature, key: crypto.randomUUID() };
    let saved: Listing;
    if(current.status==='published'){
      try {
        const result=await listingApi.revise(current,form,editReason,pendingSave.current.key);
        if(result.status!=='succeeded'){
          if(result.status==='pending')setEditUncertain(true);
          if(result.status==='denied'){pendingSave.current=null;setEditUncertain(false);}
          throw new ApiError(result.status==='pending'?503:409,result.status==='pending'?'edit_pending':'listing_frozen','');
        }
        saved=result.listing;setEditUncertain(false);void editHistory.refetch();
      } catch(cause) {
        if (cause instanceof ApiError && cause.code === "stale_revision") setSaveNeedsReview(true);
        if(!(cause instanceof ApiError)||cause.status>=500)setEditUncertain(true);
        void editHistory.refetch();throw cause;
      }
    } else {
      try { saved = await listingApi.save(current, form, pendingSave.current.key); }
      catch (cause) {
        if (cause instanceof ApiError && cause.code === "stale_revision") setSaveNeedsReview(true);
        throw cause;
      }
    }
    pendingSave.current = null;
    setRow(saved);
    setFacts(saved.facts);
    setPrice(saved.facts.price_minor===null?'':String(saved.facts.price_minor/100));
    setDirty(false);
    setQuote(null);
    setNotice(current.status==='published'?t.revisionSaved:t.saved);
    return saved;
  }
  async function save() {
    await persist();
  }
  async function publish() {
    const command = pendingPublication.current ?? (quote ? {
      listing: current, quote, key: publicationKey.current,
    } : null);
    if (!command) return;
    pendingPublication.current = command;
    setPublicationUncertain(true);
    try {
      const result = await listingApi.publish(command.listing, command.quote, command.key);
      pendingPublication.current = null;
      setPublicationUncertain(false);
      setRow(result);
      setFacts(result.facts);
      setNotice(t.published);
    } catch (cause) {
      // A publication waiting for review keeps its operation, so checking again asks about the same request.
      if (cause instanceof ApiError && cause.status < 500 && ![401, 403].includes(cause.status) && cause.code !== "publication_review_pending") {
        pendingPublication.current = null;
        setPublicationUncertain(false);
        publicationKey.current = crypto.randomUUID();
      }
      throw cause;
    }
  }
  function modify(index: number, name: keyof Modification, value: string) {
    field(
      "modifications",
      form.modifications.map((item, i) =>
        i === index ? { ...item, [name]: value } : item,
      ),
    );
  }
  async function fileUpload(
    file: File | undefined,
    kind: "public_photo" | "private_document",
  ) {
    if (uploadNeedsReview) return;
    if (!file || (pendingUpload.current.command && pendingUpload.current.command.file !== file)) return;
    setRetainedFile({file, kind});
    await run(async () => {
      if (!pendingUpload.current.command && kind === "public_photo" && !safe)
        throw new ApiError(422, "safe_photo_required", "");
      if (file.size > 8_000_000)
        throw new ApiError(413, "media_bytes_limit", "");
      let saved = pendingUpload.current.command?.listing ?? current;
      if (!pendingUpload.current.command && dirty) saved = await persist();
      if (!alive.current) return;
      setUploadUncertain(true);
      let result;
      try {
        result = await pendingUpload.current.send(
          {listing: saved, file, kind, key: crypto.randomUUID()},
          command => listingApi.upload(command.listing, command.file, command.kind, command.key),
          safe,
        );
      } catch (cause) {
        if (cause instanceof ApiError && ["stale_revision", "listing_frozen"].includes(cause.code)) setUploadNeedsReview(true);
        throw cause;
      } finally {
        if (alive.current) setUploadUncertain(pendingUpload.current.command !== null);
      }
      setRetainedFile(null);
      setRow(result.listing);
      setFacts(result.listing.facts);
      setQuote(null);
      setNotice(t.saved);
    });
  }
  async function gallery(ids: string[], cover: string) {
    await run(async () => {
      const result = await listingApi.gallery(
        current,
        ids,
        cover,
        crypto.randomUUID(),
      );
      setRow(result);
      setQuote(null);
      setNotice(t.saved);
    });
  }
  async function remove(asset: string) {
    await run(async () => {
      const result = await listingApi.remove(
        current,
        asset,
        crypto.randomUUID(),
      );
      setRow(result);
      setQuote(null);
      setNotice(t.saved);
    });
  }
  const labels = [t.facts, t.disclosure, t.photos, t.review];
  const money = (minor: number) => formatMoney(minor, "USD", locale, t.notSet);
  return (
    <PageLayout className="le-page">
      <PageHeader
        title={`${form.brand || t.newListing} ${form.model}`}
        media={<span className="hx-cover" aria-hidden="true"><Watch /></span>}
        lead={<BackControl locale={locale} href={scopedHref(`/${locale}/seller/listings`, organization)} place={t.listings} />}
        count={<span className="le-inline"><Status row={current} t={t} /><span>{t.revision} <BidiReference>{current.revision}</BidiReference></span>{current.is_demo && <span>{t.demo}</span>}</span>}
        actions={[{id:"save",label:busy ? t.working : current.status==='published'?t.saveRevision:t.save,phoneLabel:t.saveShort,icon:Save,primary:true,busy,disabled:uploadUncertain || !dirty || (!factsEditable&&!editUncertain) || (current.status==='published'&&editReason.trim().length<3),onSelect:() => void run(save)}]}
        status={<span role="status">{dirty ? t.unsaved : notice || (current.status==='published'?t.published:t.saved)}</span>}
        nav={<Segmented semantics="tabs" label={t.newListing} locale={locale === "ar" ? "ar" : "en"} value={String(step)} onValueChange={value => setStep(Number(value))}
          options={labels.map((label, i) => {const Icon = [ClipboardList, ShieldCheck, Images, Send][i]; return {value: String(i), label, icon: <Icon className={Icon === Send ? "bt-directional" : undefined} />, id: `listing-step-tab-${i}`, controls: "listing-step-panel"};})} />}
      />
      {!organization &&
        session &&
        !session.principal.permissions.includes(
          "identity.listings.publish",
        ) && (
          <div className="le-notice">
            <p>{t.verificationHint}</p>
            <ButtonLink raised href={`/${locale}/seller/verification`}>
              {t.verifySeller}
            </ButtonLink>
          </div>
        )}
      {Boolean(error) && (
        <Failure error={error} t={t} locale={locale} revision={current.status === "published"} retry={publicationUncertain ? () => void run(publish) : saveNeedsReview || uploadNeedsReview ? undefined : retainedFile && editable ? () => void fileUpload(retainedFile.file, retainedFile.kind) : dirty ? () => void run(save) : reload} />
      )}
      {saveNeedsReview && <Card><div role="status"><p>{t.saveReview}</p><Button raised disabled={busy || uploadUncertain} onClick={() => void run(async () => {
        const latest = await listingApi.read(id);
        if (alive.current) setReviewedVersion(latest);
      })}>{t.reviewCurrent}</Button>{reviewedVersion && <><p>{t.revision} <BidiReference>{reviewedVersion.revision}</BidiReference></p><CurrentFacts facts={reviewedVersion.facts} t={t} /><Button raised disabled={busy || uploadUncertain} onClick={() => {
        setRow(reviewedVersion); pendingSave.current = null; setEditUncertain(false);
        setSaveNeedsReview(false); setReviewedVersion(null); setQuote(null); setError(null);
      }}>{t.keepChanges}</Button></>}</div></Card>}
      {current.status === "publication_pending" && (
        <div className="le-notice" role="status">
          {t.pendingBody}
        </div>
      )}
      {(current.status === "paused" || current.status === "withdrawn") && (
        <div className="le-notice" role="status">
          <p>{current.status === "paused" ? t.pausedBody : t.withdrawnBody}</p>
          <ButtonLink raised variant="outline" href={scopedHref(`/${locale}/seller/lifecycle`, organization)}>{t.listingAvailability}</ButtonLink>
        </div>
      )}
      {current.status === "published" && form.sale_mode === "auction" && <Card><p>{t.scheduleHint}</p><ButtonLink raised href={scopedHref(`/${locale}/seller/auctions`, organization)}>{t.scheduleAuction}</ButtonLink></Card>}
      {current.is_hidden && (
        <div className="le-notice" role="status">
          {t.hidden}
        </div>
      )}
      {current.status === "published" && !current.is_hidden && (
        <div className="le-notice le-success" role="status">
          <p>{t.publishedBody}</p>
          <ButtonLink raised href={`/${locale}/watches/${current.id}`}>
            {t.publicWatch}
          </ButtonLink>
        </div>
      )}
      {current.status==='published'&&<section className="le-panel"><label>{t.revisionReason}<Input value={editReason} maxLength={200} disabled={busy||editUncertain||!!editHistory.data?.pending_operation_id} onChange={event=>setEditReason(event.target.value)}/></label><p>{t.revisionFence}</p>{editHistory.data?.pending_operation_id&&<Button raised disabled={busy} onClick={()=>void run(async()=>{const result=await listingApi.resumeEdit(editHistory.data!.pending_operation_id!);if(result.status==='succeeded'){setRow(result.listing);setFacts(result.listing.facts);setPrice(result.listing.facts.price_minor===null?'':String(result.listing.facts.price_minor/100));setDirty(false);setEditUncertain(false);setNotice(t.revisionSaved);}else if(result.status==='denied'){pendingSave.current=null;setEditUncertain(false);setError(new ApiError(409,'listing_frozen',''));}await editHistory.refetch();})}>{t.reconcileRevision}</Button>}{editUncertain&&<p role="status">{t.revisionOutcomePending}</p>}</section>}
      <div className="le-editor-layout">
        <div key={step} id="listing-step-panel" role="tabpanel" aria-labelledby={`listing-step-tab-${step}`} className="le-editor-main pg-detail-arrive">
          {step === 0 && (
            <section className="le-panel">
              <h2>{t.facts}</h2>
              <fieldset disabled={!factsEditable || busy}>
                <div className="le-form-grid">
                  {(["brand", "model", "reference", "location"] as const).map(
                    (name) => (
                      <label key={name}>
                        {t[name]}
                        <Input
                          value={form[name]}
                          maxLength={name === "brand" ? 100 : 160}
                          onChange={(e) => field(name, e.target.value)}
                        />
                      </label>
                    ),
                  )}
                  <label>
                    {t.year}
                    <Input
                      inputMode="numeric"
                      value={form.year ?? ""}
                      onChange={(e) => {
                        const text = normalizeDigits(e.target.value);
                        if (/^\d{0,4}$/.test(text))
                          field("year", text ? Number(text) : null);
                      }}
                    />
                  </label>
                  <label>
                    {t.price}
                    <Input
                      inputMode="decimal"
                      dir="ltr"
                      value={price}
                      onChange={(e) => {
                        setPrice(e.target.value);
                        field("price_minor", parseMinor(e.target.value));
                      }}
                      aria-invalid={price !== "" && form.price_minor === null}
                    />
                  </label>
                  <label className="le-full">
                    {t.condition}
                    <Textarea
                      rows={4}
                      maxLength={2000}
                      value={form.condition}
                      onChange={(e) => field("condition", e.target.value)}
                    />
                  </label>
                  <label>
                    {t.saleMode}
                    <Select value={form.sale_mode} aria-label={t.saleMode} disabled={!editable || current.published_at != null || busy || uploadUncertain} onValueChange={value => field("sale_mode", value as WatchFacts["sale_mode"])} options={(["fixed_price", "auction", "offer"] as const).map(mode => ({value:mode,label:t[mode]}))} />
                  </label>
                </div>
                <h3>{t.wear}</h3>
                <div className="le-form-grid">
                  {(
                    ["case", "dial", "crystal", "bracelet", "movement"] as const
                  ).map((component) => (
                    <label key={component}>
                      {t[component]}
                      <Input
                        maxLength={1000}
                        value={form.component_wear[component] ?? ""}
                        onChange={(e) =>
                          field("component_wear", {
                            ...form.component_wear,
                            [component]: e.target.value,
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
                <h3>{t.included}</h3>
                <div className="le-inline">
                  {(["box", "papers", "links"] as const).map((item) => (
                    <Checkbox className="le-check" key={item}
                        checked={form.included.includes(item)}
                        onChange={(e) => {
                          const included = e.target.checked ? [...form.included, item] : form.included.filter(value => value !== item);
                          setFacts({...form, included, no_documents: item === "papers" ? !e.target.checked : form.no_documents});
                          setDirty(true);
                          setQuote(null);
                        }}
                      >
                      {t[item]}
                    </Checkbox>
                  ))}
                </div>
                <Checkbox className="le-check"
                    checked={form.no_documents}
                    onChange={(e) => {
                      setFacts({...form, no_documents: e.target.checked, included: e.target.checked ? form.included.filter(value => value !== "papers") : form.included});
                      setDirty(true);
                      setQuote(null);
                    }}
                  >
                  {t.noDocuments}
                </Checkbox>
                <Checkbox className="le-check"
                    checked={form.ownership_confirmed}
                    onChange={(e) =>
                      field("ownership_confirmed", e.target.checked)
                    }
                  >
                  {t.ownership}
                </Checkbox>
              </fieldset>
            </section>
          )}
          {step === 1 && (
            <section className="le-panel">
              <h2>{t.disclosure}</h2>
              <p>{t.disclosureHint}</p>
              <fieldset disabled={!factsEditable || busy}>
                <label>
                  {t.modifiedQuestion}
                  <Select
                    aria-label={t.modifiedQuestion}
                    disabled={!factsEditable || busy}
                    value={form.modified === null ? "" : String(form.modified)}
                    onValueChange={(value) => {
                      field("modified", value === "" ? null : value === "true");
                      if (value === "false") {
                        setFacts({
                          ...form,
                          modified: false,
                          modifications: [],
                        });
                        setDirty(true);
                      }
                    }}
                    options={[{value:"",label:t.choose},{value:"false",label:t.no},{value:"true",label:t.yes}]}
                  />
                </label>
                {form.modified && (
                  <>
                    <div className="le-components">
                      {form.modifications.map((item, index) => (
                        <section className="le-component" key={index}>
                          <div className="le-form-grid">
                            <label>
                              {t.component}
                              <Input
                                maxLength={100}
                                value={item.component}
                                onChange={(e) =>
                                  modify(index, "component", e.target.value)
                                }
                              />
                            </label>
                            <label>
                              {t.provenance}
                              <Select aria-label={t.provenance} disabled={!factsEditable || busy} value={item.provenance} onValueChange={value => modify(index, "provenance", value)} options={(["genuine", "aftermarket", "reworked", "unknown"] as const).map(kind => ({value:kind,label:t[kind]}))} />
                            </label>
                            <label>
                              {t.modifier}
                              <Input
                                maxLength={160}
                                value={item.modifier}
                                onChange={(e) =>
                                  modify(index, "modifier", e.target.value)
                                }
                              />
                            </label>
                            <label>
                              {t.warranty}
                              <Input
                                maxLength={160}
                                value={item.warranty_issuer}
                                onChange={(e) =>
                                  modify(
                                    index,
                                    "warranty_issuer",
                                    e.target.value,
                                  )
                                }
                              />
                            </label>
                            <label className="le-full">
                              {t.notes}
                              <Textarea
                                value={item.notes}
                                maxLength={1000}
                                onChange={(e) =>
                                  modify(index, "notes", e.target.value)
                                }
                              />
                            </label>
                          </div>
                          <Button raised
                            variant="outline"
                            onClick={() =>
                              field(
                                "modifications",
                                form.modifications.filter(
                                  (_, i) => i !== index,
                                ),
                              )
                            }
                          >
                            {t.remove}
                          </Button>
                        </section>
                      ))}
                    </div>
                    <Button raised
                      variant="outline"
                      disabled={form.modifications.length >= 20}
                      onClick={() =>
                        field("modifications", [
                          ...form.modifications,
                          {
                            component: "",
                            provenance: "unknown",
                            modifier: "",
                            warranty_issuer: "",
                            notes: "",
                          },
                        ])
                      }
                    >
                      {t.addComponent} ＋
                    </Button>
                  </>
                )}
              </fieldset>
            </section>
          )}
          {step === 2 && (
            <>
              {uploadNeedsReview && <Card><div role="status"><p>{t.uploadReview}</p><Button raised disabled={busy} onClick={() => void run(async () => {
                const latest = await listingApi.read(id);
                if (!alive.current) return;
                setRow(latest); setFacts(latest.facts);
                setPrice(latest.facts.price_minor === null ? "" : String(latest.facts.price_minor / 100));
                setDirty(false); setQuote(null); setUploadNeedsReview(false);
              })}>{t.reviewCurrent}</Button></div></Card>}
              {retainedFile && !uploadNeedsReview && <Card><div role="status"><p>{editable ? t.retainedFile : t.uploadFrozen} <BidiReference>{retainedFile.file.name}</BidiReference></p>{editable && <Button raised disabled={busy || (!uploadUncertain && retainedFile.kind === "public_photo" && !safe)} onClick={() => void fileUpload(retainedFile.file, retainedFile.kind)}>{t.retry}</Button>}{!uploadUncertain && <Button raised variant="outline" disabled={busy} onClick={() => setRetainedFile(null)}>{t.discardFile}</Button>}</div></Card>}
              <section className="le-panel">
                <h2>{t.publicPhotos}</h2>
                <p>{t.photoHint}</p>
                <Checkbox className="le-check"
                    checked={safe}
                    onChange={(e) => setSafe(e.target.checked)}
                  >
                  {t.photoSafety}
                </Checkbox>
                <div className="le-upload">
                  <input
                    ref={photoInput}
                    className="bt-sr-only"
                    tabIndex={-1}
                    aria-label={t.addPhoto}
                    type="file"
                    accept="image/jpeg,image/png"
                    disabled={!editable || busy || uploadUncertain || uploadNeedsReview || !safe}
                    onChange={(e) => {
                      void fileUpload(e.target.files?.[0], "public_photo");
                      e.target.value = "";
                    }}
                  />
                  <Button
                    raised
                    variant="outline"
                    disabled={!editable || busy || uploadUncertain || uploadNeedsReview || !safe}
                    onClick={() => photoInput.current?.click()}
                  >
                    {t.addPhoto}
                  </Button>
                </div>
                <div className="le-photo-grid">
                  {current.photo_ids.map((asset, index) => (
                    <article key={asset} className="le-photo-item">
                      <OwnerPhoto
                        listingId={id}
                        assetId={asset}
                        alt={`${form.brand} ${form.model}, ${index + 1}`}
                      />
                      <div className="le-inline">
                        <Button raised
                          variant="outline"
                          disabled={
                            uploadUncertain ||
                            !editable ||
                            busy ||
                            dirty ||
                            asset === current.cover_id
                          }
                          onClick={() => void gallery(current.photo_ids, asset)}
                        >
                          {asset === current.cover_id ? t.cover : t.makeCover}
                        </Button>
                        <Button raised
                          variant="outline"
                          aria-label={t.moveEarlier}
                          disabled={!editable || busy || dirty || uploadUncertain || index === 0}
                          onClick={() => {
                            const ids = [...current.photo_ids];
                            [ids[index - 1], ids[index]] = [
                              ids[index],
                              ids[index - 1],
                            ];
                            void gallery(ids, current.cover_id!);
                          }}
                        >
                          <ArrowUp aria-hidden="true" />
                        </Button>
                        <Button raised
                          variant="outline"
                          aria-label={t.moveLater}
                          disabled={
                            uploadUncertain ||
                            !editable ||
                            busy ||
                            dirty ||
                            index === current.photo_ids.length - 1
                          }
                          onClick={() => {
                            const ids = [...current.photo_ids];
                            [ids[index + 1], ids[index]] = [
                              ids[index],
                              ids[index + 1],
                            ];
                            void gallery(ids, current.cover_id!);
                          }}
                        >
                          <ArrowDown aria-hidden="true" />
                        </Button>
                        <Button raised
                          variant="outline"
                          disabled={!editable || busy || dirty || uploadUncertain}
                          onClick={() => void remove(asset)}
                        >
                          {t.remove}
                        </Button>
                      </div>
                    </article>
                  ))}
                </div>
              </section>
              <section className="le-panel">
                <h2>{t.privateDocuments}</h2>
                <p>{t.documentHint}</p>
                <div className="le-upload">
                  <input
                    ref={documentInput}
                    className="bt-sr-only"
                    tabIndex={-1}
                    type="file"
                    aria-label={t.addDocument}
                    accept="image/jpeg,image/png,application/pdf"
                    disabled={!editable || busy || uploadUncertain || uploadNeedsReview}
                    onChange={(e) => {
                      void fileUpload(e.target.files?.[0], "private_document");
                      e.target.value = "";
                    }}
                  />
                  <Button
                    raised
                    variant="outline"
                    disabled={!editable || busy || uploadUncertain || uploadNeedsReview}
                    onClick={() => documentInput.current?.click()}
                  >
                    {t.addDocument}
                  </Button>
                </div>
                {media.error && (
                  <Failure
                    error={media.error}
                    t={t}
                    locale={locale}
                    retry={() => void media.refetch()}
                  />
                )}
                <ul className="le-document-list">
                  {media.data?.items
                    .filter((asset) => asset.kind === "private_document")
                    .map((asset, index) => (
                      <li key={asset.id}>
                        <span>
                          {t.privateDocuments} {index + 1}{" "}
                          <BidiReference>{asset.mime}</BidiReference>
                        </span>
                        <Button raised
                          variant="outline"
                          onClick={() =>
                            void run(async () => {
                              const blob = await listingApi.file(
                                id,
                                asset.id,
                                session,
                              );
                              if (!alive.current) return;
                              const url = URL.createObjectURL(blob),
                                a = document.createElement("a");
                              a.href = url;
                              a.download = "private-watch-document";
                              a.click();
                              setTimeout(() => URL.revokeObjectURL(url), 1000);
                            })
                          }
                        >
                          {t.download}
                        </Button>
                        <Button raised
                          variant="outline"
                          disabled={!editable || busy || dirty || uploadUncertain}
                          onClick={() => void remove(asset.id)}
                        >
                          {t.remove}
                        </Button>
                      </li>
                    ))}
                </ul>
              </section>
            </>
          )}
          {step === 3 && (
            <section className="le-panel">
              <h2>{t.review}</h2>
              <p>{t.complete}</p>
              <dl className="le-review">
                <div>
                  <dt>{t.saleMode}</dt>
                  <dd>{t[form.sale_mode]}</dd>
                </div>
                <div>
                  <dt>{t.price}</dt>
                  <dd>
                    <BidiReference>
                      {form.price_minor ? money(form.price_minor) : t.notSet}
                    </BidiReference>
                  </dd>
                </div>
                <div>
                  <dt>{t.photos}</dt>
                  <dd>{current.photo_ids.length}</dd>
                </div>
                <div>
                  <dt>{t.disclosure}</dt>
                  <dd>
                    {form.modified === null
                      ? t.choose
                      : form.modified
                        ? t.yes
                        : t.no}
                  </dd>
                </div>
              </dl>
              <p>{form.no_documents ? t.noDocuments : t.papers}</p>
              <p>{t.feeHint}</p>
              <Button raised
                variant="outline"
                disabled={busy || uploadUncertain || dirty || !editable}
                onClick={() =>
                  void run(async () =>
                    setQuote(
                      await listingApi.quote(current, crypto.randomUUID()),
                    ),
                  )
                }
              >
                {t.feeReview}
              </Button>
              {quote && (
                <div className="le-fee">
                  <p>
                    {t.sellerFee}:{" "}
                    <BidiReference>
                      {typeof quote.seller_commission_minor === "number"
                        ? money(quote.seller_commission_minor)
                        : t.notSet}
                    </BidiReference>
                  </p>
                  <p>
                    {t.buyerFee}:{" "}
                    <BidiReference>
                      {typeof quote.buyer_fee_minor === "number"
                        ? money(quote.buyer_fee_minor)
                        : t.notSet}
                    </BidiReference>
                  </p>
                  <small>
                    <BidiReference>{quote.schedule_id}</BidiReference>
                  </small>
                </div>
              )}
              <section aria-label={t.publicationTerms}>
                <h3>{t.publicationTerms}</h3>
                <p>{t.feeTerms}</p>
                <p>{t.returnTerms}</p>
                <p>{current.seller_type === "private" ? t.privateAssuranceTerms : t.businessAssuranceTerms}</p>
                <ButtonLink raised variant="outline" href={scopedHref(`/${locale}/inbox`, organization)}>{t.publicationSupport}</ButtonLink>
              </section>
              <div className="le-publish">
                <Button raised
                  disabled={
                    busy || uploadUncertain || dirty || !quote || !["draft", "publication_pending"].includes(current.status)
                  }
                  onClick={() => void run(publish)}
                >
                  <Send className="bt-directional" aria-hidden="true" />{busy ? t.publishing : t.publish}
                </Button>
              </div>
            </section>
          )}
        </div>
        <aside className="le-editor-aside">
          <div className="le-preview">
            {current.cover_id ? (
              <OwnerPhoto
                key={current.cover_id}
                listingId={id}
                assetId={current.cover_id}
                alt={`${form.brand} ${form.model}`}
              />
            ) : (
              <div className="le-photo-frame le-photo-empty" aria-hidden="true">
                <Watch aria-hidden="true" />
              </div>
            )}
            <div>
              <p className="le-eyebrow">{t.eyebrow}</p>
              <h2>
                {form.brand || t.notSet}
                <br />
                {form.model}
              </h2>
              <p>
                <BidiReference>{form.reference || t.notSet}</BidiReference>
              </p>
              <strong>
                <BidiReference>
                  {form.price_minor ? money(form.price_minor) : t.notSet}
                </BidiReference>
              </strong>
              <p>{form.location}</p>
              <Status row={current} t={t} />
            </div>
          </div>
          <p className="le-aside-note">{t.emptyBody}</p>
        </aside>
      </div>
      {current.status==='published'&&<Card className="le-history"><h2>{t.revisionHistory}</h2><p>{t.historyBody}</p>{editHistory.isPending&&<Skeleton label={t.loading}/>} {editHistory.error&&<Failure error={editHistory.error} t={t} locale={locale} retry={()=>void editHistory.refetch()}/>} {editHistory.data?.items.length===0&&<p>{t.noRevisions}</p>}<ul>{editHistory.data?.items.map(entry=><li key={entry.revision}><strong>{t.revision} <BidiReference>{entry.revision}</BidiReference></strong><p>{entry.reason}</p><p>{t.actor} <BidiReference>{entry.actor_id}</BidiReference> · <time dateTime={entry.created_at}>{formatDateTime(entry.created_at,locale,t.notSet)}</time></p><p>{t.price}: <BidiReference>{entry.before_facts.price_minor===null?t.notSet:money(entry.before_facts.price_minor)}</BidiReference><ArrowRight className="bt-directional" size={16} aria-hidden="true" /><BidiReference>{entry.after_facts.price_minor===null?t.notSet:money(entry.after_facts.price_minor)}</BidiReference></p></li>)}</ul></Card>}
      <footer className="le-editor-footer">
        <Button raised
          variant="outline"
          onClick={() => {
            setStep((step + 1) % 4);
            document
              .querySelector("main")
              ?.scrollTo({ top: 0, behavior: "instant" });
          }}
        >
          {labels[(step + 1) % 4]}<ArrowRight className="bt-directional" size={16} aria-hidden="true" />
        </Button>
        <Button raised
          disabled={busy || uploadUncertain || !dirty || (!factsEditable&&!editUncertain) || (current.status==='published'&&editReason.trim().length<3)}
          onClick={() => void run(save)}
        >
          {busy ? t.working : current.status==='published'?t.saveRevision:t.save}
        </Button>
      </footer>
    </PageLayout>
  );
}
