/* Version partagée du site : ouvre le coffre chiffré avec le mot de passe de la famille, puis remonte le site dans la page.
   Rien n'est gardé après la fermeture de la page : ni le mot de passe, ni la clé.
   Le même fichier sert au navigateur et aux tests (node --test tools/partage.test.js). */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else {
    root.Partage = api;
    api.demarrer(root);
  }
})(typeof self === "object" ? self : globalThis, function () {
  "use strict";

  const FORMAT = 1;
  const DERIVATION = "PBKDF2-SHA256";
  const VUE_HISTOIRE = "histoire";
  const VUE_ARBRE = "arbre";

  /* Un espace en trop, au bord ou entre deux mots, ou un accent saisi autrement ne doit pas fermer la porte à un cousin. */
  function normaliser(motDePasse) {
    return String(motDePasse).normalize("NFC").trim().replace(/ {2,}/g, " ");
  }

  function octets(base64) {
    const binaire = atob(base64);
    const sortie = new Uint8Array(binaire.length);
    for (let i = 0; i < binaire.length; i += 1) sortie[i] = binaire.charCodeAt(i);
    return sortie;
  }

  /* Les réglages du coffre sont liés au texte chiffré : les modifier fait échouer l'ouverture. */
  function etiquette(coffre) {
    return new TextEncoder().encode(`arbre-partage|${coffre.v}|${coffre.derivation}|${coffre.iterations}`);
  }

  function refus(code) {
    const erreur = new Error(code);
    erreur.code = code;
    return erreur;
  }

  async function ouvrirCoffre(coffre, motDePasse, subtle) {
    if (!coffre || coffre.v !== FORMAT || coffre.derivation !== DERIVATION) throw refus("COFFRE_INCONNU");
    const encodeur = new TextEncoder();
    const base = await subtle.importKey("raw", encodeur.encode(normaliser(motDePasse)), "PBKDF2", false, ["deriveKey"]);
    const cle = await subtle.deriveKey(
      { name: "PBKDF2", hash: "SHA-256", salt: octets(coffre.sel), iterations: coffre.iterations },
      base, { name: "AES-GCM", length: 256 }, false, ["decrypt"],
    );
    let clair;
    try {
      clair = await subtle.decrypt({ name: "AES-GCM", iv: octets(coffre.iv), additionalData: etiquette(coffre) }, cle, octets(coffre.donnees));
    } catch {
      throw refus("MOT_DE_PASSE");
    }
    return JSON.parse(new TextDecoder().decode(clair));
  }

  /* Une adresse abîmée par une messagerie (« #% ») ne doit pas empêcher l'ouverture : elle mène à l'arbre. */
  function nomDeLAncre(hash) {
    try {
      return decodeURIComponent(hash.slice(1));
    } catch {
      return "";
    }
  }

  function vueDemandee(document, hash) {
    const nom = nomDeLAncre(hash);
    if (nom === VUE_HISTOIRE) return { vue: VUE_HISTOIRE, ancre: null };
    const ancre = nom && !nom.startsWith("/") ? document.getElementById(nom) : null;
    if (ancre && ancre.closest(`[data-vue-de="${VUE_HISTOIRE}"]`)) return { vue: VUE_HISTOIRE, ancre };
    return { vue: VUE_ARBRE, ancre: null };
  }

  /* L'arbre et le récit vivent dans la même page : passer de l'un à l'autre ne redemande pas le mot de passe. */
  function monter(root, contenu) {
    const { document, location } = root;
    document.getElementById("verrou").remove();
    document.getElementById("style-verrou").remove();
    document.body.classList.remove("est-verrouille");

    contenu.styles.forEach(({ media, css }) => {
      const style = document.createElement("style");
      if (media) style.media = media;
      style.textContent = css;
      document.head.appendChild(style);
    });
    const bascule = document.createElement("style");
    /* Le mode « Plein écran » de l'arbre cache les en-têtes : celui du récit porte le seul bouton de retour, il reste visible. */
    bascule.textContent = `body[data-vue="${VUE_ARBRE}"] > [data-vue-de="${VUE_HISTOIRE}"], body[data-vue="${VUE_HISTOIRE}"] > [data-vue-de="${VUE_ARBRE}"] { display: none !important; }
      body[data-vue="${VUE_HISTOIRE}"] > .masthead[data-vue-de="${VUE_HISTOIRE}"] { display: flex !important; }`;
    document.head.appendChild(bascule);

    [VUE_ARBRE, VUE_HISTOIRE].forEach((vue) => {
      const gabarit = document.createElement("template");
      gabarit.innerHTML = contenu.corps[vue];
      [...gabarit.content.children].forEach((element) => element.setAttribute("data-vue-de", vue));
      document.body.appendChild(gabarit.content);
    });

    /* Une fiche restée ouverte dans l'arbre caché peut être, ou devenir, une fenêtre modale : le reste de la page,
       donc le récit, serait inerte au clavier et au doigt. On ferme tout en quittant l'arbre. */
    function fermerLesFenetres() {
      document.querySelectorAll("dialog[open]").forEach((fenetre) => fenetre.close());
    }

    function donnerLeFocusAuTitre(vue) {
      const titre = document.querySelector(`[data-vue-de="${vue}"] h1`);
      titre.tabIndex = -1;
      titre.focus({ preventScroll: true });
    }

    let vueAffichee = null;
    let positionDansLeRecit = 0;
    function afficher(hash) {
      const { vue, ancre } = vueDemandee(document, hash);
      const aChange = vue !== vueAffichee;
      if (aChange && vueAffichee === VUE_HISTOIRE) positionDansLeRecit = root.scrollY;
      vueAffichee = vue;
      document.body.dataset.vue = vue;
      document.body.classList.toggle(contenu.classeHistoire, vue === VUE_HISTOIRE);
      document.title = contenu.titres[vue];
      if (vue === VUE_HISTOIRE) {
        fermerLesFenetres();
        /* Revenir au récit rend la page là où on l'avait laissée, comme le bouton Retour entre deux pages. */
        if (ancre) ancre.scrollIntoView();
        else if (aChange) root.scrollTo(0, positionDansLeRecit);
      }
      /* Une fiche ouverte par l'adresse garde le focus que le site lui a donné. */
      if (aChange && !document.querySelector("dialog[open]")) donnerLeFocusAuTitre(vue);
    }

    /* Les scripts du site s'exécutent dans l'ordre de la page d'origine, l'arbre visible : ils mesurent sa place à l'écran.
       La bascule écoute l'adresse avant eux : le site ouvre une fiche dans une vue déjà affichée. */
    document.body.dataset.vue = VUE_ARBRE;
    root.addEventListener("hashchange", (event) => afficher(new URL(event.newURL).hash));
    contenu.scripts.forEach((code) => {
      const script = document.createElement("script");
      script.textContent = code;
      document.head.appendChild(script);
    });
    afficher(location.hash);
  }

  const MESSAGES = {
    MOT_DE_PASSE: "Ce mot de passe n'ouvre pas la page. Vérifiez les majuscules et les espaces, puis réessayez.",
    COFFRE_INCONNU: "Cette page a été préparée pour une version plus récente. Rechargez-la, puis réessayez.",
    NAVIGATEUR: "Ce navigateur ne sait pas ouvrir une page chiffrée. Essayez avec une version récente de Chrome, Edge, Firefox ou Safari.",
    COFFRE_ABSENT: "Le contenu de la page n'a pas été chargé. Vérifiez la connexion, puis rechargez la page.",
  };

  function demarrer(root) {
    const { document } = root;
    const formulaire = document.getElementById("verrou-formulaire");
    const champ = document.getElementById("mot-de-passe");
    const bouton = document.getElementById("verrou-ouvrir");
    const erreur = document.getElementById("verrou-erreur");
    const etat = document.getElementById("verrou-etat");
    const subtle = root.crypto && root.crypto.subtle;

    /* Seul un mot de passe refusé marque le champ comme non valide : les autres pannes ne viennent pas de la saisie. */
    function refuser(code) {
      erreur.textContent = MESSAGES[code] || MESSAGES.COFFRE_ABSENT;
      erreur.hidden = false;
      if (code === "MOT_DE_PASSE") champ.setAttribute("aria-invalid", "true");
    }

    document.getElementById("verrou-voir").addEventListener("change", (event) => {
      champ.type = event.target.checked ? "text" : "password";
    });

    async function ouvrir() {
      if (bouton.disabled) return;
      if (!root.COFFRE) return refuser("COFFRE_ABSENT");
      erreur.hidden = true;
      champ.removeAttribute("aria-invalid");
      bouton.disabled = true;
      etat.textContent = "Ouverture en cours. Cela prend quelques secondes.";
      let contenu;
      try {
        contenu = await ouvrirCoffre(root.COFFRE, champ.value, subtle);
      } catch (echec) {
        etat.textContent = "";
        bouton.disabled = false;
        refuser(echec.code);
        champ.focus();
        champ.select();
        return;
      }
      champ.value = "";
      delete root.COFFRE;
      monter(root, contenu);
    }

    /* L'ouverture ne passe pas par l'envoi du formulaire : la page hébergée vit dans un cadre isolé, qui peut
       l'interdire sans prévenir. Le bouton et la touche Entrée appellent directement l'ouverture. */
    formulaire.addEventListener("submit", (event) => event.preventDefault());
    bouton.addEventListener("click", ouvrir);
    champ.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      ouvrir();
    });

    /* Le bouton est inactif dans la page tant que ce script n'a pas pris la main : un envoi du formulaire par le
       navigateur lui-même rechargerait la page. */
    etat.textContent = "";
    if (subtle) bouton.disabled = false;
    else refuser("NAVIGATEUR");
  }

  return { FORMAT, DERIVATION, normaliser, ouvrirCoffre, etiquette, demarrer, vueDemandee };
});
