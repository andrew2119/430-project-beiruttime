"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError } from "@/lib/api/client";
import { useRouter, useSearchParams } from "next/navigation";
import { useSession } from "@/features/identity/session";
import {
  Button,
  ButtonLink,
  Card,
  Input,
  Skeleton,
  BidiReference,
  Checkbox,
  Textarea,
} from "@beirut-time/ui";
import { Radio } from "@beirut-time/ui/foundation";
import { ArrowLeft, ClipboardList, Images, Save, Send, ShieldCheck, Watch } from "lucide-react";
import { HeaderTabs } from '@beirut-time/ui';
import { PageHeader, PageLayout } from "@/shell/page-header";
import { Select } from '@beirut-time/ui';
import { normalizeDigits } from "@beirut-time/i18n";
import { useLocale } from "@/shell/locale-context";
import { useAccessContext } from "@/shell/access-context";
import type {
  Listing,
  WatchFacts,
  Modification,
  FeeQuote,
} from "@contracts/contracts-catalog/listings/v1";
import { listingApiFor, scopedHref } from "./api";
import { copy } from "./copy";
import { Failure, OwnerPhoto, SellingAs, Status, useListingSeller, type useSellingAs } from "./components";
import { parseMinor } from "./money";
import { CurrentFacts } from "./current-facts";
import { RetainedUpload } from "./upload";

export default function Editor({ id }: { id: string }) {
  const access = useAccessContext(),
    organization = useSearchParams().get("organization_id");
  return (
    <DraftLoader
      key={`${access.fingerprint}:${organization}:${id}`}
      id={id}
      fingerprint={access.fingerprint}
      organization={organization}
    />
  );
}
/** The one line under each sale method that says what it means for the buyer. */
const SALE_HINT = { fixed_price: "fixedPriceHint", auction: "auctionHint", offer: "offerHint" } as const;

/** A blank draft at the listings address. Nothing exists on the server until the first save. */
export function NewListing({ selling }: { selling: ReturnType<typeof useSellingAs> }) {
  const access = useAccessContext(), router = useRouter(), locale = useLocale();
  const organization = selling.organization;
  const blank = useMemo<Listing>(() => ({
    id: "", revision: 0, status: "draft", seller_type: organization ? "dealer" : "private", seller_label: "",
    physical_watch_id: "", is_demo: false, is_hidden: false, photo_ids: [], cover_id: null,
    published_at: null, updated_at: "", rules_version: null, fee_snapshot: null,
    facts: {brand: "", model: "", reference: "", year: null, condition: "", component_wear: {}, location: "",
      included: [], no_documents: false, modified: null, modifications: [], ownership_confirmed: false,
      sale_mode: "fixed_price", currency: "USD", price_minor: null},
  }), [organization]);
  return (
    <DraftEditor
      initial={blank}
      fingerprint={access.fingerprint}
      organization={organization}
      selling={selling}
      reload={() => undefined}
      created={saved => router.replace(scopedHref(`/${locale}/seller/listings/${saved.id}`, organization))}
    />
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
  selling,
  created,
}: {
  initial: Listing;
  fingerprint: string | null;
  organization: string | null;
  reload: () => void;
  selling?: ReturnType<typeof useSellingAs>;
  created?: (saved: Listing) => void;
}) {
  const locale = useLocale(),
    t = copy(locale);
  const session = useSession();
  const seller = useListingSeller(organization);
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
  const id = row.id, fresh = id === "";
  // A blank draft has no sale mode until the seller picks one; the facts carry a placeholder only.
  // A new listing has no sale method until the seller picks one; after that the method is the form's own.
  const [unset, setUnset] = useState(fresh);
  const [saleAsk, setSaleAsk] = useState(0);
  // A first save whose answer never arrived is sent again with the same key and the same facts, so the
  // service can recognise it and no second draft is made.
  const pendingCreate = useRef<{ key: string; body: string } | null>(null);
  const [step, setStep] = useState(0),
    [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null),
    [errorAt, setErrorAt] = useState<"top" | "publish">("top"),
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
  const [uploadUncertain, setUploadUncertain] = useState(false);
  const [uploadNeedsReview, setUploadNeedsReview] = useState(false);
  const media = useQuery({
    queryKey: ["listing-media", fingerprint, organization, id, row.revision],
    queryFn: () => listingApi.media(id),
    enabled: !fresh,
    retry: false,
  });
  const publishPlace = useRef<HTMLDivElement>(null);
  // The methods are disabled while a save runs, so the focus for a new ask waits until the save has ended.
  const focusedAsk = useRef(0);
  useEffect(() => {
    if (saleAsk <= focusedAsk.current || busy) return;
    focusedAsk.current = saleAsk;
    document.getElementById("sale-mode-fixed_price")?.focus();
  }, [saleAsk, busy]);
  useEffect(() => {
    // A publish answer is read where the button is, so it is brought into view there.
    if (error && errorAt === "publish") publishPlace.current?.scrollIntoView?.({ block: "nearest" });
  }, [error, errorAt]);
  const current = row,
    form = facts,
    chosen = unset ? null : form.sale_mode,
    editable = current.status === "draft" && !publicationUncertain,
    factsEditable = (editable || current.status === 'published') && !publicationUncertain && !editUncertain && !uploadUncertain && !uploadNeedsReview && !editHistory.data?.pending_operation_id;
  function field<K extends keyof WatchFacts>(name: K, value: WatchFacts[K]) {
    setFacts({ ...form, [name]: value });
    setDirty(true);
    setNotice("");
    setQuote(null);
  }
  async function run(action: () => Promise<void>, at: "top" | "publish" = "top") {
    setBusy(true);
    setError(null);
    setErrorAt(at);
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
    let behind = false;
    if (fresh) {
      const body = JSON.stringify({ facts: form });
      pendingCreate.current ??= { key: crypto.randomUUID(), body };
      behind = pendingCreate.current.body !== body;
      try { saved = await listingApi.create(pendingCreate.current.key, pendingCreate.current.body); }
      catch (cause) {
        if (cause instanceof ApiError && cause.status < 500) pendingCreate.current = null;
        throw cause;
      }
      pendingCreate.current = null;
    } else if(current.status==='published'){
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
    // When the draft was made from the facts of an earlier attempt, the newer form stays on screen, unsaved.
    if (!behind) {
      setFacts(saved.facts);
      setPrice(saved.facts.price_minor===null?'':String(saved.facts.price_minor/100));
    }
    setDirty(behind);
    setQuote(null);
    setNotice(current.status==='published'?t.revisionSaved:t.saved);
    created?.(saved);
    return saved;
  }
  async function save() {
    if (chosen === null) {
      setStep(0);
      setSaleAsk(ask => ask + 1);
      return;
    }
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
  const name = [form.brand, form.model].map(part => part.trim()).filter(Boolean).join(" ");
  const listedBy = selling ? (selling.organization ? selling.name : null) : seller.listedBy;
  const savedAt = row.updated_at && new Intl.DateTimeFormat(locale === "ar" ? "ar-LB" : "en-US", {
    timeZone: "Asia/Beirut", hour: "numeric", minute: "2-digit",
  }).format(new Date(row.updated_at));
  // The ownership promise reads the same wherever it shows: the tick, a correction and the current version.
  const ownership = current.seller_type === "private" ? t.ownershipPrivate : t.ownershipBusiness.replace("{business}", listedBy ?? t.yourBusiness);
  const money = (minor: number) =>
    new Intl.NumberFormat(locale === "ar" ? "ar-LB" : "en-US", {
      style: "currency",
      currency: "USD",
    }).format(minor / 100);
  return (
    <PageLayout className="le-page">
      <PageHeader
        title={name || t.newListing}
        media={<span className="hx-cover" aria-hidden="true"><Watch /></span>}
        lead={<ButtonLink chonk variant="outline" size="sm" href={scopedHref(`/${locale}/seller/listings`, organization)}><ArrowLeft className="le-directional" aria-hidden="true" />{t.listings}</ButtonLink>}
        count={fresh ? undefined : <span className="le-inline"><Status row={current} t={t} />{current.is_demo && <span>{t.demo}</span>}</span>}
        tools={(selling || listedBy) && <>{selling && <SellingAs selling={selling} disabled={busy} />}{listedBy && <p className="le-listed-by">{t.listedBy.replace("{business}", listedBy)}</p>}</>}
        actions={[{id:"save",label:busy ? t.working : current.status==='published'?t.saveRevision:t.save,phoneLabel:t.saveShort,icon:Save,primary:true,busy,disabled:uploadUncertain || !dirty || (!factsEditable&&!editUncertain) || (current.status==='published'&&editReason.trim().length<3),onSelect:() => void run(save)}]}
        status={<span role="status">{dirty ? t.unsaved : fresh ? t.notSaved : notice || (current.status==='published' ? t.published : savedAt ? t.savedAt.replace("{time}", savedAt) : t.saved)}</span>}
        nav={<HeaderTabs value={String(step)} onChange={value => setStep(Number(value))} items={labels.map((label, i) => ({id:String(i),label,icon:[ClipboardList,ShieldCheck,Images,Send][i]}))} label={t.newListing} />}
      />
      {!organization &&
        session &&
        !session.principal.permissions.includes(
          "identity.listings.publish",
        ) && (
          <div className="le-notice">
            <p>{t.verificationHint}</p>
            <ButtonLink chonk href={`/${locale}/seller/verification`}>
              {t.verifySeller}
            </ButtonLink>
          </div>
        )}
      {Boolean(error) && errorAt === "top" && (
        <Failure error={error} t={t} locale={locale} listing={id || undefined} ownership={ownership} revision={current.status === "published"} retry={publicationUncertain ? () => void run(publish, "publish") : saveNeedsReview || uploadNeedsReview ? undefined : retainedFile && editable ? () => void fileUpload(retainedFile.file, retainedFile.kind) : dirty ? () => void run(save) : reload} />
      )}
      {saveNeedsReview && <Card role="status"><p>{t.saveReview}</p><Button chonk disabled={busy || uploadUncertain} onClick={() => void run(async () => {
        const latest = await listingApi.read(id);
        if (alive.current) setReviewedVersion(latest);
      })}>{t.reviewCurrent}</Button>{reviewedVersion && <><CurrentFacts facts={reviewedVersion.facts} t={t} ownership={ownership} /><Button chonk disabled={busy || uploadUncertain} onClick={() => {
        setRow(reviewedVersion); pendingSave.current = null; setEditUncertain(false);
        setSaveNeedsReview(false); setReviewedVersion(null); setQuote(null); setError(null);
      }}>{t.keepChanges}</Button></>}</Card>}
      {current.status === "publication_pending" && (
        <div className="le-notice" role="status">
          {t.pendingBody}
        </div>
      )}
      {current.status === "published" && form.sale_mode === "auction" && <Card><p>{t.scheduleHint}</p><ButtonLink chonk href={scopedHref(`/${locale}/seller/auctions`, organization)}>{t.scheduleAuction}</ButtonLink></Card>}
      {current.is_hidden && (
        <div className="le-notice" role="status">
          {t.hidden}
        </div>
      )}
      {current.status === "published" && !current.is_hidden && (
        <div className="le-notice le-success" role="status">
          <p>{t.publishedBody}</p>
          <ButtonLink chonk href={`/${locale}/watches/${current.id}`}>
            {t.publicWatch}
          </ButtonLink>
        </div>
      )}
      {current.status==='published'&&<section className="le-panel"><label>{t.revisionReason}<Input value={editReason} maxLength={200} disabled={busy||editUncertain||!!editHistory.data?.pending_operation_id} onChange={event=>setEditReason(event.target.value)}/></label><p>{t.revisionRule}</p>{editHistory.data?.pending_operation_id&&<Button chonk disabled={busy} onClick={()=>void run(async()=>{const result=await listingApi.resumeEdit(editHistory.data!.pending_operation_id!);if(result.status==='succeeded'){setRow(result.listing);setFacts(result.listing.facts);setPrice(result.listing.facts.price_minor===null?'':String(result.listing.facts.price_minor/100));setDirty(false);setEditUncertain(false);setNotice(t.revisionSaved);}else if(result.status==='denied'){pendingSave.current=null;setEditUncertain(false);setError(new ApiError(409,'listing_frozen',''));}await editHistory.refetch();})}>{t.reconcileEdit}</Button>}{editUncertain&&<p role="status">{t.editPendingNote}</p>}</section>}
      <div className="le-editor-layout">
        <div key={step} className="le-editor-main">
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
                  <fieldset className="le-full le-sale-mode" aria-describedby={saleAsk && chosen === null ? "sale-mode-error" : undefined}>
                    <legend>{t.saleMode}</legend>
                    {(["fixed_price", "auction", "offer"] as const).map(mode => (
                      <Radio key={mode} id={`sale-mode-${mode}`} name="sale_mode" value={mode} label={t[mode]} hint={t[SALE_HINT[mode]]} checked={chosen === mode}
                        disabled={!editable || busy || uploadUncertain}
                        onCheckedChange={on => { if (on) { setUnset(false); field("sale_mode", mode); } }} />
                    ))}
                    {saleAsk > 0 && chosen === null && <p id="sale-mode-error" className="le-field-error" role="alert">{t.saleModeRequired}</p>}
                  </fieldset>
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
                  {ownership}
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
                          <Button
                            chonk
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
                    <Button
                      chonk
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
                      {t.addComponent}
                    </Button>
                  </>
                )}
              </fieldset>
            </section>
          )}
          {step === 2 && (
            <>
              {uploadNeedsReview && <Card role="status"><p>{t.uploadReview}</p><Button chonk disabled={busy} onClick={() => void run(async () => {
                const latest = await listingApi.read(id);
                if (!alive.current) return;
                setRow(latest); setFacts(latest.facts);
                setPrice(latest.facts.price_minor === null ? "" : String(latest.facts.price_minor / 100));
                setDirty(false); setQuote(null); setUploadNeedsReview(false);
              })}>{t.reviewCurrent}</Button></Card>}
              {retainedFile && !uploadNeedsReview && <Card role="status"><p>{editable ? t.retainedFile : t.uploadFrozen} <BidiReference>{retainedFile.file.name}</BidiReference></p>{editable && <Button chonk disabled={busy || (!uploadUncertain && retainedFile.kind === "public_photo" && !safe)} onClick={() => void fileUpload(retainedFile.file, retainedFile.kind)}>{t.retry}</Button>}{!uploadUncertain && <Button chonk variant="outline" disabled={busy} onClick={() => setRetainedFile(null)}>{t.discardFile}</Button>}</Card>}
              <section className="le-panel">
                <h2>{t.publicPhotos}</h2>
                <p>{t.photoHint}</p>
                <Checkbox className="le-check"
                    checked={safe}
                    onChange={(e) => setSafe(e.target.checked)}
                  >
                  {t.photoSafety}
                </Checkbox>
                <label className={`le-upload ${!safe ? "le-disabled" : ""}`}>
                  {t.addPhoto}
                  <input
                    aria-label={t.addPhoto}
                    type="file"
                    accept="image/jpeg,image/png"
                    disabled={fresh || !editable || busy || uploadUncertain || uploadNeedsReview || !safe}
                    onChange={(e) => {
                      void fileUpload(e.target.files?.[0], "public_photo");
                      e.target.value = "";
                    }}
                  />
                </label>
                <div className="le-photo-grid">
                  {current.photo_ids.map((asset, index) => (
                    <article key={asset} className="le-photo-item">
                      <OwnerPhoto
                        listingId={id}
                        assetId={asset}
                        organization={organization}
                        alt={t.photoAlt.replace("{watch}", name || t.untitledWatch).replace("{n}", new Intl.NumberFormat(locale === "ar" ? "ar-LB" : "en-US").format(index + 1))}
                      />
                      <div className="le-inline">
                        <Button
                          chonk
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
                        <Button
                          chonk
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
                          ↑
                        </Button>
                        <Button
                          chonk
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
                          ↓
                        </Button>
                        <Button
                          chonk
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
                <label className="le-upload">
                  {t.addDocument}
                  <input
                    type="file"
                    aria-label={t.addDocument}
                    accept="image/jpeg,image/png,application/pdf"
                    disabled={fresh || !editable || busy || uploadUncertain || uploadNeedsReview}
                    onChange={(e) => {
                      void fileUpload(e.target.files?.[0], "private_document");
                      e.target.value = "";
                    }}
                  />
                </label>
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
                        <Button
                          chonk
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
                        <Button
                          chonk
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
                  <dd>{chosen === null ? t.choose : t[chosen]}</dd>
                </div>
                <div>
                  <dt>{t.price}</dt>
                  <dd>
                    <BidiReference>
                      {form.price_minor ? money(form.price_minor) : t.noPrice}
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
              <Button
                chonk
                variant="outline"
                disabled={fresh || busy || uploadUncertain || dirty || !editable}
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
                  {typeof quote.seller_commission_minor === "number" && (
                    <p>
                      {t.sellerFee}:{" "}
                      <BidiReference>{money(quote.seller_commission_minor)}</BidiReference>
                    </p>
                  )}
                  {typeof quote.buyer_fee_minor === "number" && (
                    <p>
                      {t.buyerFee}:{" "}
                      <BidiReference>{money(quote.buyer_fee_minor)}</BidiReference>
                    </p>
                  )}
                </div>
              )}
              <section aria-label={t.publicationTerms}>
                <h3>{t.publicationTerms}</h3>
                <p>{t.feeTerms}</p>
                <p>{t.returnTerms}</p>
                <p>{current.seller_type === "private" ? t.privateAssuranceTerms : t.businessAssuranceTerms}</p>
                <ButtonLink chonk variant="outline" href={scopedHref(`/${locale}/inbox`, organization)}>{t.publicationSupport}</ButtonLink>
              </section>
              <div className="le-publish" ref={publishPlace}>
                <Button
                  chonk
                  disabled={
                    busy || uploadUncertain || dirty || !quote || current.status === "published"
                  }
                  onClick={() => void run(publish, "publish")}
                >
                  {busy ? t.publishing : t.publish}
                </Button>
                {Boolean(error) && errorAt === "publish" && (
                  <Failure error={error} t={t} locale={locale} listing={id || undefined} ownership={ownership} retry={publicationUncertain ? () => void run(publish, "publish") : undefined} />
                )}
                {current.status === "published" && <p className="le-publish-answer" role="status">{t.published}</p>}
              </div>
            </section>
          )}
        </div>
        {(name || current.cover_id) && <aside className="le-editor-aside">
          <div className="le-preview">
            {current.cover_id ? (
              <OwnerPhoto
                key={current.cover_id}
                listingId={id}
                assetId={current.cover_id}
                organization={organization}
                alt={name || t.untitledWatch}
              />
            ) : (
              <div className="le-photo-frame le-photo-empty" aria-hidden="true">
                <Watch aria-hidden="true" />
              </div>
            )}
            <div>
              <p className="le-eyebrow">{t.eyebrow}</p>
              <h2><bdi>{name || t.untitledWatch}</bdi></h2>
              {form.reference && (
                <p>
                  <BidiReference>{form.reference}</BidiReference>
                </p>
              )}
              <strong>
                <BidiReference>
                  {form.price_minor ? money(form.price_minor) : t.noPrice}
                </BidiReference>
              </strong>
              {form.location && <p>{form.location}</p>}
              {!fresh && <Status row={current} t={t} />}
            </div>
          </div>
        </aside>}
      </div>
      {current.status==='published'&&<Card className="le-history"><h2>{t.revisionHistory}</h2><p>{t.historyBody}</p>{editHistory.isPending&&<Skeleton label={t.loading}/>} {editHistory.error&&<Failure error={editHistory.error} t={t} locale={locale} retry={()=>void editHistory.refetch()}/>} {editHistory.data?.items.length===0&&<p>{t.noRevisions}</p>}<ul>{editHistory.data?.items.map(entry=><li key={entry.revision}><strong>{t.revision} <BidiReference>{entry.revision}</BidiReference></strong><p>{entry.reason}</p><p>{t.actor} <BidiReference>{entry.actor_id}</BidiReference> · <time dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleString(locale,{timeZone:'Asia/Beirut'})}</time></p><p>{t.price}: <BidiReference>{entry.before_facts.price_minor===null?t.noPrice:money(entry.before_facts.price_minor)} → {entry.after_facts.price_minor===null?t.noPrice:money(entry.after_facts.price_minor)}</BidiReference></p></li>)}</ul></Card>}
      <footer className="le-editor-footer">
        <Button
          chonk
          variant="outline"
          onClick={() => {
            setStep((step + 1) % 4);
            document
              .querySelector("main")
              ?.scrollTo({ top: 0, behavior: "instant" });
          }}
        >
          {labels[(step + 1) % 4]}
        </Button>
        <Button
          chonk
          disabled={busy || uploadUncertain || !dirty || (!factsEditable&&!editUncertain) || (current.status==='published'&&editReason.trim().length<3)}
          onClick={() => void run(save)}
        >
          {busy ? t.working : current.status==='published'?t.saveRevision:t.save}
        </Button>
      </footer>
    </PageLayout>
  );
}
