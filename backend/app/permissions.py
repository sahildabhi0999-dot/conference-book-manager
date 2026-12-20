"""The approved staff permission matrix, in one place.

| Action                                              | Owner | Editor | Viewer |
|-----------------------------------------------------|-------|--------|--------|
| View conferences, books, papers, preview, history   | yes   | yes    | yes    |
| Download generated PDFs                             | yes   | yes    | yes    |
| Upload/replace papers, extraction, review, finalize | yes   | yes    | no     |
| Reorder papers; import, edit and reorder posters    | yes   | yes    | no     |
| Edit front matter, template, logos, cover           | yes   | yes    | no     |
| Start/cancel/retry book generation                  | yes   | yes    | no     |
| Delete a paper or poster, clear posters, delete PDF | yes   | no     | no     |
| Invite staff, change roles, revoke access           | yes   | no     | no     |
| View the audit log                                  | yes   | no     | no     |

Every rule is enforced here on the server; the web app only hides controls for convenience.
"""

from typing import Annotated

from fastapi import Depends

from app.dependencies import CurrentMembership, current_membership, require_roles
from app.models import Role

AnyMembership = Annotated[CurrentMembership, Depends(current_membership)]
EditMembership = Annotated[CurrentMembership, Depends(require_roles(Role.OWNER, Role.EDITOR))]
OwnerMembership = Annotated[CurrentMembership, Depends(require_roles(Role.OWNER))]
