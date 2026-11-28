// Bookáček – úvodní stránka (blokující skript v hlavičce): přihlašovací odkaz z e-mailu, který skončil tady,
// předá aplikaci na /prihlaseni; značka „js“ zapne záložky ukázek bez probliknutí.
if (/[#&](access_token|error_code|error)=/.test(location.hash)) location.replace('/prihlaseni' + location.hash);
document.documentElement.classList.add('js');
